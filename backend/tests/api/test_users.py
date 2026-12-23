"""Account administration: admin only."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import User, UserSession
from tests.conftest import PASSWORD, ClientFactory, FakeClock, UserFactory, error_code

USERS = "/api/v1/users"
LOGIN = "/api/v1/auth/login"
NEW_USER = {
    "email": "noor@example.test",
    "display_name": "Noor",
    "password": "a-long-enough-password",
    "is_admin": False,
}


@pytest.fixture
def admin(make_user: UserFactory) -> User:
    return make_user(email="admin@example.test", display_name="Admin", is_admin=True)


@pytest.fixture
def admin_client(as_user: ClientFactory, admin: User) -> TestClient:
    return as_user(admin)


class TestAccessControl:
    def test_signed_out_is_401(self, api: TestClient) -> None:
        assert api.get(USERS).status_code == 401
        assert api.post(USERS, json=NEW_USER).status_code == 401
        assert api.patch(f"{USERS}/1", json={"display_name": "X"}).status_code == 401

    def test_non_admin_is_403(
        self, as_user: ClientFactory, make_user: UserFactory, db: Session
    ) -> None:
        client = as_user(make_user())

        responses = [
            client.get(USERS),
            client.post(USERS, json=NEW_USER),
            client.patch(f"{USERS}/1", json={"is_admin": True}),
        ]

        assert [response.status_code for response in responses] == [403, 403, 403]
        assert {error_code(response) for response in responses} == {"forbidden"}
        assert db.execute(select(User).where(User.email == NEW_USER["email"])).first() is None


class TestCreate:
    def test_creates_an_account_that_can_sign_in(
        self, admin_client: TestClient, api: TestClient
    ) -> None:
        response = admin_client.post(USERS, json=NEW_USER)

        assert response.status_code == 201
        body = response.json()
        assert body == {
            "id": body["id"],
            "email": "noor@example.test",
            "display_name": "Noor",
            "is_admin": False,
        }
        login = api.post(LOGIN, json={"email": NEW_USER["email"], "password": NEW_USER["password"]})
        assert login.status_code == 200

    def test_duplicate_email_is_409_ignoring_case(self, admin_client: TestClient) -> None:
        assert admin_client.post(USERS, json=NEW_USER).status_code == 201

        response = admin_client.post(USERS, json={**NEW_USER, "email": "NOOR@example.test"})

        assert response.status_code == 409
        assert error_code(response) == "email_taken"
        # The failed insert must not have broken the session for later requests.
        assert admin_client.get(USERS).status_code == 200

    @pytest.mark.parametrize(
        ("change", "field"),
        [
            ({"email": "not-an-email"}, "email"),
            ({"email": "two words@example.test"}, "email"),
            ({"display_name": "   "}, "display_name"),
            ({"display_name": "x" * 81}, "display_name"),
            ({"password": "short"}, "password"),
            ({"is_admin": "maybe"}, "is_admin"),
            ({"role": "owner"}, "role"),
        ],
    )
    def test_invalid_input_is_422_naming_the_field(
        self, admin_client: TestClient, change: dict[str, object], field: str
    ) -> None:
        response = admin_client.post(USERS, json={**NEW_USER, **change})

        assert response.status_code == 422
        assert [detail["field"] for detail in response.json()["error"]["details"]] == [field]

    def test_the_password_is_never_returned_or_stored_in_clear(
        self, admin_client: TestClient, db: Session
    ) -> None:
        response = admin_client.post(USERS, json=NEW_USER)

        assert NEW_USER["password"] not in response.text
        stored = db.execute(
            select(User.password_hash).where(User.email == NEW_USER["email"])
        ).scalar_one()
        assert stored.startswith("$argon2id$")


class TestList:
    def test_walks_every_user_once_in_id_order(
        self, admin_client: TestClient, admin: User, make_user: UserFactory
    ) -> None:
        expected = [admin.id] + [make_user().id for _ in range(6)]

        seen: list[int] = []
        cursor: str | None = None
        while True:
            params: dict[str, str | int] = {"limit": 3}
            if cursor:
                params["cursor"] = cursor
            page = admin_client.get(USERS, params=params).json()
            assert len(page["items"]) <= 3
            seen += [user["id"] for user in page["items"]]
            cursor = page["next_cursor"]
            if cursor is None:
                break

        assert seen == expected

    def test_q_matches_a_prefix_of_email_or_name_ignoring_case(
        self, admin_client: TestClient, make_user: UserFactory
    ) -> None:
        by_email = make_user(email="zara@example.test", display_name="Someone")
        by_name = make_user(email="other@example.test", display_name="Zadie Smith")
        make_user(email="liz@example.test", display_name="Liz Azari")

        response = admin_client.get(USERS, params={"q": "ZA"})

        assert [user["id"] for user in response.json()["items"]] == [by_email.id, by_name.id]

    def test_q_is_a_literal_prefix_not_a_like_pattern(
        self, admin_client: TestClient, make_user: UserFactory
    ) -> None:
        make_user(email="plain@example.test", display_name="Plain")
        literal = make_user(email="odd@example.test", display_name="100% sure")

        assert admin_client.get(USERS, params={"q": "%"}).json()["items"] == []
        matched = admin_client.get(USERS, params={"q": "100%"}).json()["items"]
        assert [user["id"] for user in matched] == [literal.id]

    @pytest.mark.parametrize("cursor", ["!!!", "WyJhIl0", "W3RydWVd", "WzEsMl0"])
    def test_bad_cursor_is_400(self, admin_client: TestClient, cursor: str) -> None:
        response = admin_client.get(USERS, params={"cursor": cursor})

        assert response.status_code == 400
        assert error_code(response) == "invalid_cursor"

    def test_limit_out_of_range_is_422(self, admin_client: TestClient) -> None:
        assert admin_client.get(USERS, params={"limit": 101}).status_code == 422


class TestUpdate:
    def test_changes_name_and_admin_flag(
        self, admin_client: TestClient, make_user: UserFactory
    ) -> None:
        user = make_user(email="ben@example.test", display_name="Ben")

        response = admin_client.patch(
            f"{USERS}/{user.id}", json={"display_name": "Benjamin", "is_admin": True}
        )

        assert response.status_code == 200
        assert response.json() == {
            "id": user.id,
            "email": "ben@example.test",
            "display_name": "Benjamin",
            "is_admin": True,
        }

    def test_password_reset_ends_sessions_and_lifts_a_lock(
        self,
        admin_client: TestClient,
        api: TestClient,
        as_user: ClientFactory,
        make_user: UserFactory,
        clock: FakeClock,
        db: Session,
    ) -> None:
        user = make_user(email="ben@example.test")
        old_session = as_user(user)
        for _ in range(5):
            api.post(LOGIN, json={"email": user.email, "password": "wrong-password"})

        response = admin_client.patch(
            f"{USERS}/{user.id}", json={"password": "a-brand-new-password"}
        )

        assert response.status_code == 200
        assert old_session.get("/api/v1/auth/me").status_code == 401
        remaining = db.execute(select(UserSession).where(UserSession.user_id == user.id))
        assert remaining.first() is None
        old = api.post(LOGIN, json={"email": user.email, "password": PASSWORD})
        assert old.status_code == 401
        new = api.post(LOGIN, json={"email": user.email, "password": "a-brand-new-password"})
        assert new.status_code == 200

    def test_unknown_user_is_404(self, admin_client: TestClient) -> None:
        response = admin_client.patch(f"{USERS}/999999", json={"display_name": "Ghost"})

        assert response.status_code == 404
        assert error_code(response) == "not_found"

    def test_an_admin_cannot_remove_their_own_admin_flag(
        self, admin_client: TestClient, admin: User, db: Session
    ) -> None:
        response = admin_client.patch(f"{USERS}/{admin.id}", json={"is_admin": False})

        assert response.status_code == 409
        assert error_code(response) == "cannot_demote_self"
        db.refresh(admin)
        assert admin.is_admin is True

    @pytest.mark.parametrize(
        "body",
        [{}, {"email": "new@example.test"}, {"password": "short"}, {"display_name": ""}],
    )
    def test_invalid_input_is_422(
        self, admin_client: TestClient, admin: User, body: dict[str, object]
    ) -> None:
        response = admin_client.patch(f"{USERS}/{admin.id}", json=body)

        assert response.status_code == 422
        assert error_code(response) == "validation_failed"

    @pytest.mark.parametrize("user_id", ["abc", "0", str(2**63)])
    def test_id_that_cannot_be_a_row_id_is_422(
        self, admin_client: TestClient, user_id: str
    ) -> None:
        response = admin_client.patch(f"{USERS}/{user_id}", json={"display_name": "X"})

        assert response.status_code == 422
