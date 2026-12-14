"""WebSocket 3D Video-Call Hub & Proactive Web Notification Channel."""

from __future__ import annotations

import logging
from typing import Any

from fastapi import WebSocket

from rin_assistant.domain.ports.notifications import NotificationChannelPort, NotificationPayload

logger = logging.getLogger(__name__)


class WebSocketCallHub(NotificationChannelPort):
    """Manages active 3D video-call WebSockets and broadcasts live proactive alerts."""

    def __init__(self) -> None:
        self._connections: dict[str, WebSocket] = {}

    @property
    def channel_name(self) -> str:
        return "web"

    @property
    def active_sessions(self) -> list[str]:
        return list(self._connections.keys())

    async def register(self, session_id: str, websocket: WebSocket) -> None:
        await websocket.accept()
        self._connections[session_id] = websocket

    def unregister(self, session_id: str) -> None:
        self._connections.pop(session_id, None)

    async def send_json(self, session_id: str, data: dict[str, Any]) -> bool:
        ws = self._connections.get(session_id)
        if ws is None:
            return False
        try:
            await ws.send_json(data)
            return True
        except Exception:
            self.unregister(session_id)
            return False

    async def send(self, payload: NotificationPayload) -> bool:
        """Broadcasts proactive reminders & breakdown nudges to all live Web 3D Call tabs."""
        if not self._connections:
            return False
        event = {
            "type": "proactive_notification",
            "title": payload.title,
            "message": payload.message,
            "kind": payload.kind,
            "emotion": payload.emotion.value,
            "ticket_id": payload.ticket_id,
            "reminder_id": payload.reminder_id,
            "actions": payload.actions,
        }
        sent_any = False
        for session_id in list(self._connections.keys()):
            if await self.send_json(session_id, event):
                sent_any = True
        return sent_any
