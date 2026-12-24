"""Routers: HTTP only. Parse the request, call one service, shape the response."""

from fastapi import APIRouter, Depends

from app.deps import require_csrf_header
from app.routers import (
    assignments,
    auth,
    criteria,
    health,
    imports,
    items,
    members,
    projects,
    queue,
    users,
)

# The CSRF header check runs first on every route, before authentication and validation.
api_router = APIRouter(dependencies=[Depends(require_csrf_header)])
api_router.include_router(health.router)
api_router.include_router(auth.router)
api_router.include_router(users.router)
api_router.include_router(projects.router)
api_router.include_router(members.router)
api_router.include_router(criteria.router)
api_router.include_router(imports.router)
api_router.include_router(items.router)
api_router.include_router(queue.router)
api_router.include_router(assignments.project_router)
api_router.include_router(assignments.router)

__all__ = ["api_router"]
