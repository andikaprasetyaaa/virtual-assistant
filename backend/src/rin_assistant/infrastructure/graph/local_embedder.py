"""Local text embedder (no cloud API): sentence-transformers on the Mac's GPU (MPS), CUDA or CPU.

The default model, BAAI/bge-m3, is multilingual (Indonesian + English) and is also served by
Cloudflare Workers AI as ``@cf/baai/bge-m3``: the Worker embeds search queries online with the
same model, so its query vectors match the vectors stored here.

Needs the optional ``embed`` extra: ``uv pip install -e '.[embed]'``.
"""

from __future__ import annotations

import logging
import threading
from typing import Any

from rin_assistant.domain.ports.knowledge_graph import TextEmbedderPort

logger = logging.getLogger(__name__)


class SentenceTransformerEmbedder(TextEmbedderPort):
    """Lazy-loaded sentence-transformers model; the weights load on first use."""

    def __init__(
        self,
        model_name: str = "BAAI/bge-m3",
        *,
        dimension: int = 1024,
        device: str = "auto",
        batch_size: int = 32,
        max_seq_length: int = 1024,
    ) -> None:
        self._model_name = model_name
        self._dimension = dimension
        self._device = device
        self._batch_size = batch_size
        self._max_seq_length = max_seq_length
        self._model: Any = None
        self._lock = threading.Lock()

    @property
    def model_name(self) -> str:
        return self._model_name

    @property
    def dimension(self) -> int:
        return self._dimension

    def _resolve_device(self) -> str:
        if self._device != "auto":
            return self._device
        import torch

        if torch.backends.mps.is_available():
            return "mps"
        if torch.cuda.is_available():
            return "cuda"
        return "cpu"

    def _load(self) -> Any:
        with self._lock:
            if self._model is None:
                try:
                    from sentence_transformers import SentenceTransformer
                except ImportError as exc:
                    raise RuntimeError(
                        "Local embeddings need the 'embed' extra: uv pip install -e '.[embed]'"
                    ) from exc
                device = self._resolve_device()
                model = SentenceTransformer(self._model_name, device=device)
                if device in {"mps", "cuda"}:
                    model.half()
                model.max_seq_length = min(self._max_seq_length, model.max_seq_length or self._max_seq_length)
                dim_of = getattr(model, "get_embedding_dimension", None) or model.get_sentence_embedding_dimension
                actual = dim_of()
                if actual and actual != self._dimension:
                    raise RuntimeError(
                        f"{self._model_name} makes {actual}-dim vectors but KNOWLEDGE_EMBEDDING_DIM={self._dimension}"
                    )
                logger.info("Loaded embedding model %s on %s", self._model_name, device)
                self._model = model
        return self._model

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        if not texts:
            return []
        vectors = self._load().encode(
            texts,
            batch_size=self._batch_size,
            normalize_embeddings=True,
            convert_to_numpy=True,
            show_progress_bar=False,
        )
        return [[float(x) for x in row] for row in vectors]

    def embed_query(self, text: str) -> list[float]:
        return self.embed_documents([text])[0]
