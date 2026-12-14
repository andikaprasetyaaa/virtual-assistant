"""FastAPI REST & Real-Time WebSocket 3D Video-Call Integration Tests."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from rin_assistant.config import Settings
from rin_assistant.interfaces.api.app import create_app


def _make_app(tmp_path: Path):
    settings = Settings(
        google_api_key="",
        telegram_bot_token="",
        voice_engine="none",
        stt_provider="none",
        scheduler_enabled=False,
        data_dir=str(tmp_path / "data"),
        sqlite_db_path=str(tmp_path / "data" / "api_test.db"),
        langgraph_checkpoint_db=str(tmp_path / "data" / "api_ckpt.db"),
        knowledge_dir=str(tmp_path / "knowledge"),
    )
    return create_app(settings=settings, start_background=False)


def test_rest_api_full_lifecycle(tmp_path: Path) -> None:
    app = _make_app(tmp_path)
    with TestClient(app) as client:
        # 1. Health & capabilities
        h = client.get("/api/v1/health")
        assert h.status_code == 200
        body = h.json()
        assert body["status"] == "ok"
        assert len(body["agents"]["sub_agents"]) == 5

        sk = client.get("/api/v1/skills")
        assert sk.status_code == 200
        assert len(sk.json()["skills"]) >= 6

        # 2. Ticket creation with LangGraph audit + subtask toggle
        created = client.post(
            "/api/v1/tickets",
            json={
                "title": "Susun presentasi arsitektur AI",
                "description": "Deck eksekutif 10 slide",
                "priority": "high",
                "estimated_minutes": 120,
                "run_critical_audit": True,
                "auto_breakdown": True,
            },
        )
        assert created.status_code == 200
        data = created.json()
        code = data["ticket"]["code"]
        assert code == "RIN-001"
        assert len(data["ticket"]["subtasks"]) >= 3

        first_sub_id = data["ticket"]["subtasks"][0]["id"]
        toggled = client.patch(f"/api/v1/subtasks/{first_sub_id}", json={"is_done": True})
        assert toggled.status_code == 200
        assert toggled.json()["is_done"] is True

        # 3. Reminder & Memory & Knowledge endpoints
        rem = client.post(
            "/api/v1/reminders",
            json={"title": "Cek progress", "message": "Jangan lupa review slide 1-5", "in_minutes": 15},
        )
        assert rem.status_code == 200

        mem = client.post(
            "/api/v1/memories",
            json={"content": "Suka penjelasan ringkas dan langsung to the point", "category": "preference"},
        )
        assert mem.status_code == 200

        doc = client.post(
            "/api/v1/knowledge",
            json={"title": "Personal OKR Q4", "content": "Target utama Q4 adalah meluncurkan asisten 3D RIN."},
        )
        assert doc.status_code == 200
        search = client.get("/api/v1/knowledge/search", params={"q": "asisten 3D RIN"})
        assert search.status_code == 200
        assert len(search.json()) >= 1


def test_websocket_3d_video_call_and_barge_in(tmp_path: Path) -> None:
    app = _make_app(tmp_path)
    with TestClient(app) as client:
        with client.websocket_connect("/ws/call/session-test-1") as ws:
            ready = ws.receive_json()
            assert ready["type"] == "ready"
            assert ready["assistant_name"] == "Rin"

            ws.send_json({"type": "user_text", "text": "Halo Rin!", "voice_enabled": False})
            thinking = ws.receive_json()
            assert thinking["type"] == "assistant_thinking"

            reply = ws.receive_json()
            assert reply["type"] == "assistant_reply"
            assert reply["display_text"]
            assert reply["emotion"] in {"happy", "warm", "neutral", "thinking", "skeptical"}

            # Barge-in interrupt protocol
            ws.send_json({"type": "interrupt"})
            interrupted = ws.receive_json()
            assert interrupted["type"] == "interrupted"
