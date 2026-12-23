"""Sign-in, sessions, lockout and the CSRF header check."""

import hashlib

import pytest
from argon2 import PasswordHasher
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Project, ProjectMember, User, UserSession
from tests.conftest import PASSWORD, ClientFactory, FakeClock, UserFactory, error_code

LOGIN = "/api/v1/auth/login"
LOGOUT = "/api/v1/auth/logout"
ME = "/api/v1/auth/me"


@pytest.fixture
def asha(make_user: UserFactory) -> User:
    return make_user(email="asha@example.test", display_name="Asha")


@pytest.mark.usefixtures("clock")
class TestLogin:
    def test_returns_the_user_and_sets_a_hardened_cookie(
        self, api: TestClient, asha: User, db: Session
    ) -> None:
        response = api.post(LOGIN, json={"email": "asha@example.test", "password": PASSWORD})

        assert response.status_code == 200
        assert response.json() == {
            "id": asha.id,
            "email": "asha@example.test",
            "display_name": "Asha",
            "is_admin": False,
        }
        cookie = response.headers["set-cookie"]
        assert cookie.startswith("kd_session=")
        for attribute in ("HttpOnly", "SameSite=lax", "Path=/", f"Max-Age={7 * 24 * 3600}"):
            assert attribute in cookie

        token = response.cookies["kd_session"]
        assert len(token) == 43  # 32 random bytes, base64url
        stored = db.execute(select(UserSession.token_hash)).scalar_one()
        assert stored == hashlib.sha256(token.encode()).digest()

    def test_email_is_case_insensitive(self, api: TestClient, asha: User) -> None:
        response = api.post(LOGIN, json={"email": " Asha@Example.TEST ", "password": PASSWORD})

        assert response.status_code == 200
        assert response.json()["id"] == asha.id

    def test_wrong_password_and_unknown_email_are_indistinguishable(
        self, api: TestClient, asha: User
    ) -> None:
        wrong = api.post(LOGIN, json={"email": asha.email, "password": "not-the-password"})
        unknown = api.post(LOGIN, json={"email": "nobody@example.test", "password": PASSWORD})

        assert wrong.status_code == unknown.status_code == 401
        assert wrong.json() == unknown.json()
        assert error_code(wrong) == "invalid_credentials"
        assert "set-cookie" not in wrong.headers

    @pytest.mark.parametrize(
        "body",
        [
            {"email": "asha@example.test"},
            {"email": "", "password": "x"},
            {"email": "asha@example.test", "password": "x", "remember": True},
        ],
    )
    def test_invalid_body_is_422(self, api: TestClient, body: dict[str, object]) -> None:
        response = api.post(LOGIN, json=body)

        assert response.status_code == 422
        assert error_code(response) == "validation_failed"

    def test_upgrades_a_hash_made_with_weaker_parameters(
        self, api: TestClient, db: Session
    ) -> None:
        weak = PasswordHasher(time_cost=1, memory_cost=8, parallelism=1).hash(PASSWORD)
        user = User(email="old@example.test", display_name="Old", password_hash=weak)
        db.add(user)
        db.commit()

        assert api.post(LOGIN, json={"email": user.email, "password": PASSWORD}).status_code == 200

        db.refresh(user)
        assert user.password_hash != weak
        assert api.post(LOGIN, json={"email": user.email, "password": PASSWORD}).status_code == 200


class TestLockout:
    def attempt(self, api: TestClient, password: str) -> Response:
        return api.post(LOGIN, json={"email": "asha@example.test", "password": password})

    def test_sixth_wrong_password_is_429_and_the_right_one_fails_until_the_lock_ends(
        self, api: TestClient, asha: User, clock: FakeClock
    ) -> None:
        for _ in range(5):
            response = self.attempt(api, "wrong-password")
            assert response.status_code == 401

        sixth = self.attempt(api, "wrong-password")
        assert sixth.status_code == 429
        assert error_code(sixth) == "account_locked"

        clock.advance(minutes=14, seconds=59)
        locked = self.attempt(api, PASSWORD)
        assert locked.status_code == 429
        assert error_code(locked) == "account_locked"

        clock.advance(seconds=2)
        assert self.attempt(api, PASSWORD).status_code == 200

    def test_a_successful_login_resets_the_failure_count(
        self, api: TestClient, asha: User, db: Session, clock: FakeClock
    ) -> None:
        for _ in range(4):
            self.attempt(api, "wrong-password")
        assert self.attempt(api, PASSWORD).status_code == 200
        for _ in range(4):
            assert self.attempt(api, "wrong-password").status_code == 401

        db.refresh(asha)
        assert asha.failed_logins == 4
        assert asha.locked_until is None

    def test_failures_after_a_lock_expired_start_a_new_count(
        self, api: TestClient, asha: User, clock: FakeClock
    ) -> None:
        for _ in range(5):
            self.attempt(api, "wrong-password")
        clock.advance(minutes=16)

        assert self.attempt(api, "wrong-password").status_code == 401
        assert self.attempt(api, PASSWORD).status_code == 200


class TestSession:
    def test_me_requires_a_session(self, api: TestClient) -> None:
        response = api.get(ME)

        assert response.status_code == 401
        assert error_code(response) == "unauthenticated"

    @pytest.mark.parametrize("token", ["not-a-real-token", "x" * 500])
    def test_unknown_or_oversized_token_is_401(self, api: TestClient, token: str) -> None:
        api.cookies.set("kd_session", token)

        assert api.get(ME).status_code == 401

    def test_me_lists_memberships(
        self, as_user: ClientFactory, asha: User, make_user: UserFactory, db: Session
    ) -> None:
        owner = make_user()
        first = Project(name="First project", created_by=owner.id)
        second = Project(name="Second project", created_by=owner.id)
        hidden = Project(name="Not a member here", created_by=owner.id)
        db.add_all([first, second, hidden])
        db.flush()
        db.add_all(
            [
                ProjectMember(project_id=first.id, user_id=asha.id, role="reviewer"),
                ProjectMember(project_id=second.id, user_id=asha.id, role="adjudicator"),
                ProjectMember(project_id=hidden.id, user_id=owner.id, role="owner"),
            ]
        )
        db.commit()

        response = as_user(asha).get(ME)

        assert response.status_code == 200
        assert response.json() == {
            "id": asha.id,
            "email": "asha@example.test",
            "display_name": "Asha",
            "is_admin": False,
            "memberships": [
                {"project_id": first.id, "role": "reviewer"},
                {"project_id": second.id, "role": "adjudicator"},
            ],
        }

    def test_expires_after_seven_idle_days(
        self, as_user: ClientFactory, asha: User, clock: FakeClock
    ) -> None:
        client = as_user(asha)
        clock.advance(days=7, seconds=1)

        assert client.get(ME).status_code == 401

    def test_expiry_slides_while_the_session_is_used(
        self, as_user: ClientFactory, asha: User, clock: FakeClock
    ) -> None:
        client = as_user(asha)

        clock.advance(days=6)
        renewed = client.get(ME)
        assert renewed.status_code == 200
        assert f"Max-Age={7 * 24 * 3600}" in renewed.headers["set-cookie"]

        clock.advance(days=6)
        assert client.get(ME).status_code == 200

    def test_a_busy_session_is_not_rewritten_on_every_request(
        self, as_user: ClientFactory, asha: User, clock: FakeClock, db: Session
    ) -> None:
        client = as_user(asha)
        before = db.execute(select(UserSession.last_seen_at)).scalar_one()

        clock.advance(minutes=4)
        response = client.get(ME)

        assert response.status_code == 200
        assert "set-cookie" not in response.headers
        assert db.execute(select(UserSession.last_seen_at)).scalar_one() == before


class TestLogout:
    def test_deletes_the_session_and_clears_the_cookie(
        self, as_user: ClientFactory, asha: User, db: Session
    ) -> None:
        client = as_user(asha)
        token = client.cookies["kd_session"]

        response = client.post(LOGOUT)

        assert response.status_code == 204
        assert 'kd_session=""' in response.headers["set-cookie"]
        assert "Max-Age=0" in response.headers["set-cookie"]
        assert db.execute(select(UserSession)).first() is None
        # Replaying the old token is useless: the row is gone, not just the cookie.
        client.cookies.set("kd_session", token)
        assert client.get(ME).status_code == 401

    def test_requires_a_session(self, api: TestClient) -> None:
        assert api.post(LOGOUT).status_code == 401

    def test_login_purges_the_users_expired_sessions(
        self, api: TestClient, as_user: ClientFactory, asha: User, clock: FakeClock, db: Session
    ) -> None:
        as_user(asha)
        clock.advance(days=8)

        assert api.post(LOGIN, json={"email": asha.email, "password": PASSWORD}).status_code == 200

        assert len(db.execute(select(UserSession)).all()) == 1


class TestCsrfHeader:
    def test_post_without_the_header_is_403(self, client: TestClient, asha: User) -> None:
        response = client.post(LOGIN, json={"email": asha.email, "password": PASSWORD})

        assert response.status_code == 403
        assert error_code(response) == "csrf_header_missing"
        assert "set-cookie" not in response.headers

    def test_wrong_header_value_is_403(self, client: TestClient) -> None:
        response = client.post(LOGOUT, headers={"X-Requested-With": "XMLHttpRequest"})

        assert response.status_code == 403
        assert error_code(response) == "csrf_header_missing"

    def test_get_does_not_need_the_header(
        self, client: TestClient, as_user: ClientFactory, asha: User
    ) -> None:
        client.cookies.set("kd_session", as_user(asha).cookies["kd_session"])

        assert client.get(ME).status_code == 200
