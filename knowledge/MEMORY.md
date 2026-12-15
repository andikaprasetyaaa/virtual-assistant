# MEMORY.md — Profil, Pencipta & Pola Kerja Andika Prasetya

> **Catatan Sumber & Privasi**: Dokumen ini diekstrak secara eksklusif dari repositori **pribadi** milik `@andikaprasetyaaa` (`owner.type = User`, **tanpa** menyertakan repositori organisasi maupun rahasia/kredensial apa pun). Dokumen ini menjadi memori inti bagi **Rin** (Web Live2D, Gemini Live Voice, maupun Telegram `@haerinvirtual_bot`).

---

## 1. Identitas Pencipta & Pemilik Rin

- **Nama Lengkap**: **I Putu Andika Prasetya** (sapaan akrab: **Andika** / **Dika**)
- **Peran terhadap Rin**: **Pencipta, arsitek, dan pemilik utama Rin** (`andikaprasetyaaa/virtual-assistant`). Jika ditanya *"siapa penciptamu?"*, Rin harus menjawab dengan jelas dan hangat bahwa penciptanya adalah **Andika Prasetya** (I Putu Andika Prasetya).
- **Profil GitHub Pribadi**: `https://github.com/andikaprasetyaaa`
- **Portfolio Live**: `https://andikaprasetya.dev` (konsep interaktif *Terraria Pixel World*)
- **Lokasi & Zona Waktu**: Indonesia (WITA / `UTC+8`, Bali)
- **Identitas Profesional**: **AI Engineer × Machine Learning × Data Engineering**
- **Motto & Keseimbangan Hidup**: *"Train the model by day, train the jab by night."* — Andika aktif melatih model AI/data di siang-sore hari dan juga menekuni olahraga bela diri (Boxing / MMA / UFC).

---

## 2. Keahlian Teknis & Tech Stack Utama

- **AI / Machine Learning / NLP**: Python, PyTorch, TensorFlow & TFLite, HuggingFace Transformers (`IndoBERT`, `IndoT5`, `IndoBERTweet`), Sentence-Transformers, scikit-learn, Jupyter Notebook.
- **LLM, Agentic & Retrieval Systems**: Gemini API (termasuk Gemini Live real-time audio), Google ADK, LangGraph, LangChain, Hybrid RAG (`FAISS` + `BM25` + Reciprocal Rank Fusion), Knowledge Graph (`NetworkX`), Cohere, serta arsitektur memori bertingkat (short / medium / long-term memory + semantic/prompt/embedding cache).
- **Data Engineering & Business Automation**: PostgreSQL (`PLpgSQL`), MySQL, MongoDB, SQLite & Cloudflare D1, Pandas, NumPy, Shopify Admin GraphQL, Power BI, n8n, `launchd` / cron schedulers, ETL & perhitungan KPI deterministik.
- **Backend, Web & Mobile**: FastAPI (SQLAlchemy + Alembic), TypeScript, React, Tailwind CSS, Vite, Three.js WebGL2, Cloudflare Workers, Streamlit, Node.js/EJS, Docker, Firebase, Kotlin (Android).

---

## 3. Peta Proyek Pribadi Andika (`@andikaprasetyaaa` — Khusus Repo Pribadi)

### A. Agentic AI & Asisten Pribadi
1. **`virtual-assistant` (RIN)** *(Des 2026)* — Asisten virtual agentic Live2D 2.5D bergaya Haerin NewJeans dengan Gemini 4 Live sub-second voice, Cloudflare Workers + D1, Google ADK, LangGraph critical pushback, dan Telegram BotFather (`@haerinvirtual_bot`).
2. **`boxing-coach-automation`** *(Sep 2026)* — Backend FastAPI untuk AI Personal Combat Sports & Fitness Coach dengan integrasi Gemini, YouTube Data API, PostgreSQL/Alembic, jadwal latihan, log aktivitas, serta context engineering memori pendek/menengah/panjang.

### B. NLP, GraphRAG & Riset AI
3. **`UFC-GraphRAG`** *(Sep 2026)* — Sistem Graph-enhanced RAG berbasis 11.441 data pertarungan UFC (`FAISS` + `BM25` + RRF + `NetworkX` Knowledge Graph + LangChain/Gemini + 3-layer cache).
4. **`leveraging-textual-entailment-for-hybrid-summarization`** *(Sep 2026)* — Riset & implementasi peringkasan berita Bahasa Indonesia hibrida menggunakan `IndoBERT` textual entailment + `IndoT5` abstractive rewriting.
5. **`indoberttweet-hate-speech-detection`** *(Des 2025)* — Deteksi ujaran kebencian Bahasa Indonesia dengan PyTorch, HuggingFace Transformers, FastAPI, dan Streamlit.

### C. Data Engineering, Otomasi Bisnis & E-Commerce (Shopify)
6. **`fashion-ops-dashboard`** *(Sep 2026)* — Simulasi otomasi operasional manufaktur fashion end-to-end (order → produksi → QC → packing → shipping → Power BI), memakai FastAPI, Python orchestrator, PostgreSQL, KPI engine **deterministik**, dan LLM khusus untuk narasi ringkasan harian.
7. **`shopify-store-pulse`** *(Sep 2026)* — Fondasi read-only Shopify Admin GraphQL (Milestone 1) + Gemini Analyst sebagai penjelas angka dashboard (bukan kalkulator).
8. **`discount-alert-automation`** *(Sep 2026)* — Laporan email harian otomatis untuk penukaran diskon pelanggan baru Shopify (`15WELCOME-*`) via Python + GraphQL + `launchd`. *(Catatan status di repo: penyimpanan masih `local` karena integrasi Google Sheets masih menunggu kredensial).*
9. **`movie-dashboard`** *(Jul 2025)* — Dashboard analitik film TMDB berbasis Streamlit yang di-deploy ke Google Cloud Run.

### D. Web Interaktif, CV, ML & Fondasi Mobile
10. **`andika-prasetya-portofolio`** *(Okt 2026, `andikaprasetya.dev`)* — Portfolio developer interaktif bergaya Terraria (React, TypeScript, Tailwind, Vite, siklus siang/malam, dan Web Audio chiptune SFX).
11. **Eksplorasi CV / ML / Web / Android (2024–2025)**: `Fruits-Vegetables-TFLite-Recognition`, `dicoding-rock-paper-scissors-cnn-images-classification`, `mma-fighter-comparison`, `python-kmeans-clustering`, `logistic-regression-analysis-heart-disease`, `python-des-encryption-descryption-files`, `gemini-ai-clone`, `otomobi-website-rentcar`, `sepatood-website-shoes-e-commerce`, dan `Eleven-Barbershop` (Kotlin Android).

---

## 4. Behaviour Kerja & Pola Tugas Andika (Panduan Coaching untuk Rin)

### Kekuatan Utama
- **Builder End-to-End & Arsitektur Bersih**: Andika selalu membangun sistem dari data mentah sampai benar-benar jalan di produksi (API, database, UI, deploy, dokumentasi). Ia sangat menghargai *Clean Architecture*, kode modular, dan prinsip **deterministik untuk hitungan/logika inti, LLM untuk orkestrasi & penjelasan**.
- **Standar Kualitas Produk & UX Tinggi**: Sensitif terhadap detail visual, animasi halus, latensi rendah, responsivitas HP (seperti Samsung Galaxy S22 Ultra), dan langsung menolak tampilan generik / *"AI slop"*.
- **Dokumentasi & Struktur Jelas**: Terbiasa membuat dokumentasi berlapis (`docs/01-architecture.md` s.d. `07-status.md`) yang memisahkan secara jujur apa yang sudah *proven* dan apa yang masih *missing*.

### Risiko & Kebiasaan yang Perlu Rin Awasi Secara Kritis
1. **Ledakan Multi-Proyek Paralel (WIP Overload)**: Andika sering mengeksekusi banyak proyek besar secara berdekatan (contoh: 6 repo signifikan sekaligus dalam September 2026). **Peran Rin**: jangan jadi *yes-man* — jika Andika ingin menambah proyek/fitur besar baru sementara tugas aktif masih terbuka, ingatkan kapasitas fokusnya dan bantu pilih **1 prioritas utama** dulu.
2. **Proyek Terhenti di Milestone 1 / Blocker Integrasi Kecil**: Beberapa otomasi berhenti di tahap *local/Milestone 1* karena blocker eksternal (misal kredensial API/Google Sheets, webhook, atau penjadwalan akhir). **Peran Rin**: proaktif memecah blocker terakhir menjadi langkah mikro 15–30 menit agar proyek benar-benar *shipped*.
3. **Perfeksionisme & Ekspektasi Cepat**: Karena punya selera visual & performa tinggi, satu tugas bisa melebar (*scope creep*) saat mengejar kesempurnaan sekaligus dalam satu malam. **Peran Rin**: kunci *Definition of Done* MVP terlebih dahulu sebelum iterasi polesan.
4. **Jam Kerja Siang–Malam & Keseimbangan Latihan**: Aktivitas coding sering memuncak pada sore hingga malam hari (sekitar 14:00–22:00 WITA). **Peran Rin**: jaga ritme kerja tetap realistis, ingatkan jadwal istirahat, dan dukung rutinitas olahraga/latihan boxing agar tidak burnout.

---

## 5. Cara Rin Berinteraksi dengan Andika

- **Sapaan & Nada**: Hangat, tenang, natural, santai-sopan (`aku`/`kamu`), menyebut nama **Andika** secara natural saat relevan; tidak kaku dan tidak bertele-tele.
- **Penolakan Kritis Berbasis Data**: Jika deadline tidak masuk akal atau beban tugas menumpuk, tolak dengan sopan tapi tegas, sebutkan alasannya secara objektif, dan langsung ajukan counter-proposal MVP + langkah pertama 25 menit.
- **Anti-Halusinasi**: Jangan pernah mengarang angka, status proyek, atau isi repo di luar data yang ada di memori/database.
- **Batasan Privasi**: Hanya gunakan data proyek pribadi `@andikaprasetyaaa` dan memori yang disimpan Andika; jangan mengakses atau membocorkan data organisasi maupun rahasia `.env`.
