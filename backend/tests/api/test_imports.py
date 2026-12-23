"""JSONL import: both modes, the line-numbered report, limits, and who may import."""

import json
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import AuditEvent, ImportBatch, Item, Project, User
from tests.conftest import (
    ClientFactory,
    ProjectFactory,
    QueryCounter,
    UserFactory,
    error_code,
)


def imports_url(project: Project) -> str:
    return f"/api/v1/projects/{project.id}/imports"


def line(number: int = 1, **changes: Any) -> dict[str, Any]:
    return {
        "external_id": f"ext-{number:04d}",
        "prompt": f"Summarise article {number}.",
        "response": f"Summary {number}.",
        "model_label": "model-a",
        **changes,
    }


def jsonl(rows: list[Any]) -> bytes:
    return "\n".join(row if isinstance(row, str) else json.dumps(row) for row in rows).encode()


def upload(
    client: TestClient,
    project: Project,
    content: bytes,
    *,
    mode: str | None = None,
    filename: str = "items.jsonl",
) -> Response:
    return client.post(
        imports_url(project),
        params={} if mode is None else {"mode": mode},
        files={"file": (filename, content, "application/jsonl")},
    )


def item_count(db: Session, project: Project) -> int:
    return db.execute(
        select(func.count()).select_from(Item).where(Item.project_id == project.id)
    ).scalar_one()


@pytest.fixture
def owner(make_user: UserFactory) -> User:
    return make_user(display_name="Olivia Owner")


@pytest.fixture
def project(make_project: ProjectFactory, owner: User) -> Project:
    return make_project(owner, reviews_per_item=3)


@pytest.fixture
def owner_client(as_user: ClientFactory, owner: User) -> TestClient:
    return as_user(owner)


class TestAccessControl:
    def test_signed_out_is_401(self, api: TestClient, project: Project) -> None:
        assert upload(api, project, jsonl([line()])).status_code == 401
        assert api.get(imports_url(project)).status_code == 401

    @pytest.mark.parametrize("role", ["reviewer", "adjudicator"])
    def test_only_owners_import_or_read_history(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        make_user: UserFactory,
        owner: User,
        db: Session,
        role: str,
    ) -> None:
        member = make_user()
        shared = make_project(owner, **{f"{role}s": (member,)})
        client = as_user(member)

        post = upload(client, shared, jsonl([line()]))

        assert post.status_code == 403
        assert error_code(post) == "forbidden"
        assert client.get(imports_url(shared)).status_code == 403
        assert item_count(db, shared) == 0

    def test_non_member_gets_404_and_stores_nothing(
        self, as_user: ClientFactory, make_user: UserFactory, project: Project, db: Session
    ) -> None:
        client = as_user(make_user())

        assert upload(client, project, jsonl([line()])).status_code == 404
        assert client.get(imports_url(project)).status_code == 404
        assert item_count(db, project) == 0

    def test_upload_without_csrf_header_is_403(
        self, owner_client: TestClient, project: Project, db: Session
    ) -> None:
        response = owner_client.post(
            imports_url(project),
            files={"file": ("items.jsonl", jsonl([line()]))},
            headers={"X-Requested-With": ""},
        )

        assert response.status_code == 403
        assert error_code(response) == "csrf_header_missing"
        assert item_count(db, project) == 0


class TestImport:
    def test_stores_every_line_and_reports(
        self, owner_client: TestClient, project: Project, owner: User, db: Session
    ) -> None:
        rows = [
            line(1),
            line(2, model_label="model-b", priority=10, metadata={"topic": "sport", "n": 2}),
            line(3, prompt="Ünïcödé \u2028 separator stays inside the string"),
        ]

        response = upload(owner_client, project, jsonl(rows), filename="batch one.jsonl")

        assert response.status_code == 201
        body = response.json()
        assert body == {
            "batch_id": body["batch_id"],
            "total_lines": 3,
            "accepted": 3,
            "rejected": 0,
            "errors": [],
        }
        items = db.execute(select(Item).order_by(Item.id)).scalars().all()
        assert [item.external_id for item in items] == ["ext-0001", "ext-0002", "ext-0003"]
        second = items[1]
        assert (second.model_label, second.priority, second.metadata_) == (
            "model-b",
            10,
            {"topic": "sport", "n": 2},
        )
        assert items[2].prompt == rows[2]["prompt"]
        assert {item.batch_id for item in items} == {body["batch_id"]}
        # Copied from the project at import time, and every item starts unclaimed and open.
        assert {
            (item.reviews_needed, item.slots_taken, item.submitted_count, item.status)
            for item in items
        } == {(3, 0, 0, "open")}
        batch = db.execute(select(ImportBatch)).scalar_one()
        assert (batch.filename, batch.uploaded_by, batch.accepted) == (
            "batch one.jsonl",
            owner.id,
            3,
        )
        event = db.execute(select(AuditEvent)).scalar_one()
        assert (event.action, event.entity, event.entity_id, event.actor_id) == (
            "import.created",
            "import_batch",
            batch.id,
            owner.id,
        )
        assert event.data == {
            "filename": "batch one.jsonl",
            "mode": "strict",
            "accepted": 3,
            "rejected": 0,
        }

    def test_tolerates_blank_lines_crlf_and_a_bom_and_keeps_physical_line_numbers(
        self, owner_client: TestClient, project: Project
    ) -> None:
        content = (
            b"\xef\xbb\xbf"
            + json.dumps(line(1)).encode()
            + b"\r\n\r\n   \r\n"
            + b'{"external_id": "broken"\r\n'
            + json.dumps(line(2)).encode()
            + b"\r\n"
        )

        response = upload(owner_client, project, content, mode="skip_invalid")

        assert response.status_code == 201
        body = response.json()
        assert (body["total_lines"], body["accepted"], body["rejected"]) == (3, 2, 1)
        assert body["errors"] == [{"line": 4, "field": "", "issue": "is not valid JSON"}]

    @pytest.mark.parametrize("status", ["draft", "active"])
    def test_allowed_in_draft_and_active_projects(
        self, as_user: ClientFactory, make_project: ProjectFactory, owner: User, status: str
    ) -> None:
        target = make_project(owner, status=status)

        assert upload(as_user(owner), target, jsonl([line()])).status_code == 201

    def test_archived_project_is_409(
        self, as_user: ClientFactory, make_project: ProjectFactory, owner: User, db: Session
    ) -> None:
        archived = make_project(owner, status="archived")

        response = upload(as_user(owner), archived, jsonl([line()]))

        assert response.status_code == 409
        assert error_code(response) == "project_archived"
        assert item_count(db, archived) == 0

    def test_the_same_external_id_may_exist_in_two_projects(
        self, owner_client: TestClient, make_project: ProjectFactory, project: Project, owner: User
    ) -> None:
        other = make_project(owner)

        assert upload(owner_client, project, jsonl([line(1)])).status_code == 201
        assert upload(owner_client, other, jsonl([line(1)])).status_code == 201

    def test_filename_is_reduced_to_a_printable_base_name(
        self, owner_client: TestClient, project: Project, db: Session
    ) -> None:
        upload(owner_client, project, jsonl([line()]), filename="../../etc/passwd.jsonl")

        assert db.execute(select(ImportBatch.filename)).scalar_one() == "passwd.jsonl"

    def test_losing_a_race_with_another_import_is_409_and_stores_nothing(
        self,
        owner_client: TestClient,
        project: Project,
        db: Session,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        assert upload(owner_client, project, jsonl([line(1)])).status_code == 201
        # Simulate the other import committing between the duplicate check and the insert.
        monkeypatch.setattr("app.repos.items.existing_external_ids", lambda *args, **kwargs: set())

        response = upload(owner_client, project, jsonl([line(2), line(1)]))

        assert response.status_code == 409
        assert error_code(response) == "import_conflict"
        assert item_count(db, project) == 1
        assert len(db.execute(select(ImportBatch)).all()) == 1


class TestModes:
    """Acceptance: a 1000-line file with 3 bad lines."""

    @pytest.fixture
    def thousand_lines(self) -> bytes:
        rows: list[Any] = [line(number) for number in range(1, 1001)]
        rows[99] = "{not json"  # line 100
        rows[499] = line(500, prompt="")  # line 500
        rows[998] = line(1, response="same external id as line 1")  # line 999
        return jsonl(rows)

    def test_strict_rejects_the_whole_file_and_lists_the_three_lines(
        self, owner_client: TestClient, project: Project, thousand_lines: bytes, db: Session
    ) -> None:
        response = upload(owner_client, project, thousand_lines, mode="strict")

        assert response.status_code == 422
        body = response.json()
        assert (body["batch_id"], body["total_lines"], body["accepted"], body["rejected"]) == (
            None,
            1000,
            0,
            3,
        )
        assert [(error["line"], error["field"]) for error in body["errors"]] == [
            (100, ""),
            (500, "prompt"),
            (999, "external_id"),
        ]
        assert body["errors"][2]["issue"] == "duplicate of line 1"
        assert item_count(db, project) == 0
        assert db.execute(select(ImportBatch)).first() is None
        assert db.execute(select(AuditEvent)).first() is None

    def test_strict_rejection_also_carries_the_error_envelope(
        self, owner_client: TestClient, project: Project, thousand_lines: bytes
    ) -> None:
        error = upload(owner_client, project, thousand_lines).json()["error"]

        assert error["code"] == "validation_failed"
        assert error["message"] == "3 of 1000 lines are invalid; nothing was imported."
        assert [detail["field"] for detail in error["details"]] == [
            "lines.100",
            "lines.500.prompt",
            "lines.999.external_id",
        ]

    def test_skip_invalid_stores_the_other_997(
        self, owner_client: TestClient, project: Project, thousand_lines: bytes, db: Session
    ) -> None:
        response = upload(owner_client, project, thousand_lines, mode="skip_invalid")

        assert response.status_code == 201
        body = response.json()
        assert (body["total_lines"], body["accepted"], body["rejected"]) == (1000, 997, 3)
        assert [error["line"] for error in body["errors"]] == [100, 500, 999]
        assert item_count(db, project) == 997
        batch = db.get(ImportBatch, body["batch_id"])
        assert batch is not None
        assert (batch.total_lines, batch.accepted, batch.rejected) == (1000, 997, 3)

    def test_strict_is_the_default(
        self, owner_client: TestClient, project: Project, thousand_lines: bytes
    ) -> None:
        assert upload(owner_client, project, thousand_lines).status_code == 422

    def test_reimporting_the_same_file_reports_existing_ids(
        self, owner_client: TestClient, project: Project, db: Session
    ) -> None:
        content = jsonl([line(1), line(2)])
        assert upload(owner_client, project, content).status_code == 201

        strict = upload(owner_client, project, content)
        skipping = upload(owner_client, project, jsonl([line(2), line(3)]), mode="skip_invalid")

        assert strict.status_code == 422
        assert strict.json()["errors"] == [
            {"line": 1, "field": "external_id", "issue": "already exists in this project"},
            {"line": 2, "field": "external_id", "issue": "already exists in this project"},
        ]
        assert skipping.status_code == 201
        assert (skipping.json()["accepted"], skipping.json()["rejected"]) == (1, 1)
        assert item_count(db, project) == 3

    def test_at_most_100_errors_are_listed_but_all_are_counted(
        self, owner_client: TestClient, project: Project
    ) -> None:
        rows = [line(number, model_label="") for number in range(1, 151)]

        body = upload(owner_client, project, jsonl(rows), mode="skip_invalid").json()

        assert (body["accepted"], body["rejected"]) == (0, 150)
        assert len(body["errors"]) == 100
        assert body["errors"][-1]["line"] == 100


class TestLineValidation:
    @pytest.mark.parametrize(
        ("row", "field"),
        [
            ("[1, 2, 3]", ""),
            ('"just a string"', ""),
            ("{'single': 'quotes'}", ""),
            ('{"external_id": "a", "prompt": "p", "response": "r", "model_label": NaN}', ""),
            ({key: value for key, value in line().items() if key != "prompt"}, "prompt"),
            (line(external_id=""), "external_id"),
            (line(external_id="x" * 121), "external_id"),
            (line(external_id=42), "external_id"),
            (line(prompt="x" * 20001), "prompt"),
            (line(response=None), "response"),
            (line(response="bad\x00byte"), "response"),
            (line(model_label="x" * 61), "model_label"),
            (line(model_label=["a"]), "model_label"),
            (line(metadata="not an object"), "metadata"),
            (line(metadata={"blob": "x" * 2048}), "metadata"),
            (line(metadata={"nul": "a\x00b"}), "metadata"),
            (line(priority=101), "priority"),
            (line(priority=-101), "priority"),
            (line(priority=1.5), "priority"),
            (line(priority="5"), "priority"),
            (line(priority=True), "priority"),
            (line(label="typo of model_label"), "label"),
        ],
    )
    def test_bad_line_is_reported_with_its_number_and_field(
        self, owner_client: TestClient, project: Project, row: Any, field: str, db: Session
    ) -> None:
        response = upload(owner_client, project, jsonl([line(7), row]))

        assert response.status_code == 422
        errors = response.json()["errors"]
        assert [(error["line"], error["field"]) for error in errors] == [(2, field)]
        assert errors[0]["issue"]
        assert item_count(db, project) == 0

    def test_a_line_with_several_problems_lists_each_but_counts_once(
        self, owner_client: TestClient, project: Project
    ) -> None:
        body = upload(owner_client, project, jsonl([line(prompt="", priority=500)])).json()

        assert body["rejected"] == 1
        assert sorted(error["field"] for error in body["errors"]) == ["priority", "prompt"]

    def test_boundary_values_are_accepted(self, owner_client: TestClient, project: Project) -> None:
        rows = [
            line(
                1,
                external_id="x" * 120,
                prompt="p" * 20000,
                response="r" * 20000,
                model_label="m" * 60,
                priority=-100,
            ),
            line(2, priority=100, metadata={"k": "v" * 2000}),
        ]

        assert upload(owner_client, project, jsonl(rows)).status_code == 201


class TestLimits:
    def test_empty_file_is_422(self, owner_client: TestClient, project: Project) -> None:
        response = upload(owner_client, project, b"\n  \n")

        assert response.status_code == 422
        assert response.json()["error"]["details"] == [
            {"field": "file", "issue": "the file has no lines"}
        ]

    def test_file_that_is_not_utf8_is_400(self, owner_client: TestClient, project: Project) -> None:
        response = upload(owner_client, project, b'{"external_id": "\xff\xfe"}')

        assert response.status_code == 400
        assert error_code(response) == "invalid_encoding"

    def test_file_over_5_mb_is_413(
        self, owner_client: TestClient, project: Project, db: Session
    ) -> None:
        content = jsonl([line(number, prompt="p" * 19000) for number in range(1, 280)])
        assert 5 * 1024 * 1024 < len(content) < 6 * 1024 * 1024

        response = upload(owner_client, project, content)

        assert response.status_code == 413
        assert error_code(response) == "file_too_large"
        assert "5 MB" in response.json()["error"]["message"]
        assert item_count(db, project) == 0

    def test_more_than_5000_lines_is_413(self, owner_client: TestClient, project: Project) -> None:
        minimal = '{"external_id":"%d","prompt":"p","response":"r","model_label":"m"}'
        content = "\n".join(minimal % number for number in range(5001)).encode()

        response = upload(owner_client, project, content)

        assert response.status_code == 413
        assert error_code(response) == "too_many_lines"
        assert "5000 lines" in response.json()["error"]["message"]

    def test_exactly_5000_lines_is_accepted(
        self, owner_client: TestClient, project: Project, db: Session
    ) -> None:
        minimal = '{"external_id":"%d","prompt":"p","response":"r","model_label":"m"}'
        content = "\n".join(minimal % number for number in range(5000)).encode()

        response = upload(owner_client, project, content)

        assert response.status_code == 201
        assert item_count(db, project) == 5000

    def test_request_declared_larger_than_the_cap_is_413_before_authentication(
        self, api: TestClient, project: Project
    ) -> None:
        response = upload(api, project, b"x" * (6 * 1024 * 1024 + 1))

        assert response.status_code == 413
        assert error_code(response) == "payload_too_large"
        assert response.headers["X-Request-ID"]

    def test_streamed_body_larger_than_the_cap_is_413(
        self, owner_client: TestClient, project: Project
    ) -> None:
        def chunks() -> Iterator[bytes]:
            for _ in range(7):
                yield b"x" * (1024 * 1024)

        response = owner_client.post(
            imports_url(project),
            content=chunks(),
            headers={"Content-Type": "multipart/form-data; boundary=x"},
        )

        assert response.status_code == 413
        assert error_code(response) == "payload_too_large"

    def test_missing_file_part_is_422(self, owner_client: TestClient, project: Project) -> None:
        response = owner_client.post(imports_url(project), files={"other": ("a.txt", b"x")})

        assert response.status_code == 422
        assert response.json()["error"]["details"][0]["field"] == "file"

    def test_unknown_mode_is_422(self, owner_client: TestClient, project: Project) -> None:
        response = upload(owner_client, project, jsonl([line()]), mode="lenient")

        assert response.status_code == 422
        assert response.json()["error"]["details"][0]["field"] == "mode"


class TestHistory:
    def test_lists_batches_newest_first_with_the_uploader(
        self, owner_client: TestClient, project: Project, owner: User
    ) -> None:
        first = upload(owner_client, project, jsonl([line(1)]), filename="first.jsonl").json()
        second = upload(
            owner_client,
            project,
            jsonl([line(2), "oops"]),
            mode="skip_invalid",
            filename="second.jsonl",
        ).json()
        upload(owner_client, project, jsonl(["oops"]), filename="rejected.jsonl")

        response = owner_client.get(imports_url(project))

        assert response.status_code == 200
        body = response.json()
        assert body["next_cursor"] is None
        newest, oldest = body["items"]
        assert newest == {
            "id": second["batch_id"],
            "filename": "second.jsonl",
            "total_lines": 2,
            "accepted": 1,
            "rejected": 1,
            "uploaded_by": {"id": owner.id, "display_name": "Olivia Owner"},
            "created_at": newest["created_at"],
        }
        assert oldest["id"] == first["batch_id"]

    def test_pages_by_cursor_and_is_scoped_to_the_project(
        self, owner_client: TestClient, make_project: ProjectFactory, project: Project, owner: User
    ) -> None:
        other = make_project(owner)
        upload(owner_client, other, jsonl([line(1)]))
        ids = [
            upload(owner_client, project, jsonl([line(number)])).json()["batch_id"]
            for number in range(1, 4)
        ]

        first = owner_client.get(imports_url(project), params={"limit": 2}).json()
        second = owner_client.get(
            imports_url(project), params={"limit": 2, "cursor": first["next_cursor"]}
        ).json()

        assert [batch["id"] for batch in first["items"] + second["items"]] == ids[::-1]
        assert second["next_cursor"] is None

    def test_a_page_costs_the_same_number_of_queries_whatever_its_size(
        self, owner_client: TestClient, project: Project, queries: QueryCounter
    ) -> None:
        for number in range(1, 5):
            upload(owner_client, project, jsonl([line(number)]))

        queries.reset()
        owner_client.get(imports_url(project), params={"limit": 1})
        one = queries.count
        queries.reset()
        owner_client.get(imports_url(project), params={"limit": 4})

        assert queries.count == one == 3

    def test_bad_cursor_is_400(self, owner_client: TestClient, project: Project) -> None:
        response = owner_client.get(imports_url(project), params={"cursor": "@@"})

        assert response.status_code == 400
        assert error_code(response) == "invalid_cursor"
