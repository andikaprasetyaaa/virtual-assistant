# Third-party notices for `.claude/skills/`

These skills were selected from `andikaprasetyaaa/omni-agent` at commit `4481beb`, after the audit described in `.claude/skills/SKILLS_MANIFEST.json`. Each skill keeps its upstream license. `SKILLS_MANIFEST.json` records the provenance, the status (verbatim or adapted) and the SHA-256 hash of every installed file.

| Skill | Upstream (pinned commit) | License | Status |
| :--- | :--- | :--- | :--- |
| `verification-before-completion` | obra/superpowers (`522986d`) | MIT | verbatim |
| `dispatching-parallel-agents` | obra/superpowers (`522986d`) | MIT | verbatim |
| `test-driven-development` | obra/superpowers (`522986d`) | MIT | verbatim |
| `systematic-debugging` | obra/superpowers (`522986d`) | MIT | adapted: two skill-name references (`superpowers:` prefix removed) |
| `finishing-a-development-branch` | obra/superpowers (`522986d`) | MIT | adapted: Superpowers-only `.superpowers/` checks removed; local ship-gate note |
| `shipping-and-launch` | addyosmani/agent-skills (`57d90c8`) | MIT | verbatim |
| `planning-and-task-breakdown` | addyosmani/agent-skills (`57d90c8`) | MIT | adapted: local note mapping `tasks/plan.md` to the run plan |
| `incremental-implementation` | addyosmani/agent-skills (`57d90c8`) | MIT | adapted: local note (commit only when authorized; project commands) |
| `security-and-hardening` | addyosmani/agent-skills (`57d90c8`) | MIT | adapted: one skill reference (`debugging-and-error-recovery` → `systematic-debugging`) |
| `retro` | mattpocock/skills (`4cf254e`) | MIT | adapted: memory sources, guardrail recording step, no `writing-for-agents` dependency |
| `differential-review` | trailofbits/skills (`c8b8821`) | CC-BY-SA-4.0 | adapted: see `differential-review/MODIFICATIONS.md` |
| `skill-scout` | andikaprasetyaaa/omni-agent (`4481beb`), from `omni-skill-orchestrator` | MIT | adapted (rewritten) |

## obra/superpowers: MIT License

```text
MIT License

Copyright (c) 2025 Jesse Vincent

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## addyosmani/agent-skills: MIT License

```text
MIT License

Copyright (c) 2025 Addy Osmani

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## mattpocock/skills: MIT License

```text
MIT License

Copyright (c) 2026 Matt Pocock

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## andikaprasetyaaa/omni-agent: MIT License

```text
MIT License

Copyright (c) 2026 Omni Agent Skills Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## trailofbits/skills: CC-BY-SA-4.0

`differential-review` is © Trail of Bits, licensed under the Creative Commons Attribution-ShareAlike 4.0 International License. The full license text ships with the skill as `differential-review/UPSTREAM_LICENSE.txt`, and the changes made here are listed in `differential-review/MODIFICATIONS.md`. The adapted skill is shared under the same license.
