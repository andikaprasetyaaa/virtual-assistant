"""Small, dependency-free vector helpers for semantic memory."""

from __future__ import annotations

import math
from collections.abc import Sequence


def mean_unit_vector(vectors: Sequence[Sequence[float]]) -> list[float]:
    """Average of ``vectors`` scaled to unit length: one vector that stands for a whole conversation.

    With unit-length chunk vectors this is the direction a conversation leans overall, so two
    conversations can be compared with one cosine instead of chunk by chunk.
    """
    if not vectors:
        return []
    dim = len(vectors[0])
    if any(len(v) != dim for v in vectors):
        raise ValueError("vectors differ in dimension")
    total = [math.fsum(column) for column in zip(*vectors, strict=True)]
    norm = math.sqrt(math.fsum(x * x for x in total))
    return [x / norm for x in total] if norm else total


def cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    dot = math.fsum(x * y for x, y in zip(a, b, strict=True))
    norm = math.sqrt(math.fsum(x * x for x in a)) * math.sqrt(math.fsum(y * y for y in b))
    return dot / norm if norm else 0.0
