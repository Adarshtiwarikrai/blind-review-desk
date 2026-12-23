"""Routers: HTTP only. Parse the request, call one service, shape the response."""

from fastapi import APIRouter

from app.routers import health

api_router = APIRouter()
api_router.include_router(health.router)

__all__ = ["api_router"]
