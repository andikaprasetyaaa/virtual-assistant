"""Zero-dependency hybrid BM25 / cosine-overlap semantic scorer for Memory & RAG."""

from __future__ import annotations

import math
import re
from collections import Counter

_TOKEN_RE = re.compile(r"[a-zA-Z0-9\u00C0-\u024F]+")
_STOPWORDS = frozenset(
    {
        "dan",
        "yang",
        "di",
        "ke",
        "dari",
        "untuk",
        "ini",
        "itu",
        "dengan",
        "pada",
        "saya",
        "aku",
        "kamu",
        "ada",
        "tidak",
        "bisa",
        "the",
        "and",
        "for",
        "with",
        "that",
        "this",
        "from",
        "are",
        "was",
        "have",
        "you",
    }
)


def tokenize(text: str) -> list[str]:
    return [
        t.lower()
        for t in _TOKEN_RE.findall(text)
        if len(t) > 1 and t.lower() not in _STOPWORDS
    ]


def rank_texts(query: str, documents: list[str]) -> list[tuple[int, float]]:
    """Scores candidate texts against `query` using IDF-weighted cosine similarity + substring boost."""
    if not documents:
        return []
    q_tokens = tokenize(query)
    q_lower = query.strip().lower()
    if not q_tokens:
        return [(idx, 0.5) for idx in range(len(documents))]

    doc_tokens = [tokenize(d) for d in documents]
    n_docs = len(documents)
    df: Counter[str] = Counter()
    for tokens in doc_tokens:
        df.update(set(tokens))

    def idf(term: str) -> float:
        return math.log((n_docs + 1.0) / (df.get(term, 0) + 1.0)) + 1.0

    q_counts = Counter(q_tokens)
    q_vec = {t: (1.0 + math.log(c)) * idf(t) for t, c in q_counts.items()}
    q_norm = math.sqrt(sum(v * v for v in q_vec.values())) or 1.0

    scored: list[tuple[int, float]] = []
    for idx, tokens in enumerate(doc_tokens):
        if not tokens:
            continue
        d_counts = Counter(tokens)
        dot = 0.0
        d_sq = 0.0
        for term, cnt in d_counts.items():
            weight = (1.0 + math.log(cnt)) * idf(term)
            d_sq += weight * weight
            if term in q_vec:
                dot += weight * q_vec[term]
        cos = dot / (q_norm * (math.sqrt(d_sq) or 1.0))
        phrase_boost = 0.35 if q_lower and q_lower in documents[idx].lower() else 0.0
        score = round(cos + phrase_boost, 4)
        if score > 0.0:
            scored.append((idx, score))

    scored.sort(key=lambda pair: pair[1], reverse=True)
    return scored
