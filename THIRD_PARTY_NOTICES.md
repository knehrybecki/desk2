# Third-party notices

## Command-line parsing for native command views

Portions of the command-line reader (simple commands, wrappers, declined
pipelines, lists and stdout redirections) are adapted from MIT-licensed
software:

```
MIT License

Copyright (c) 2026 Stencil Labs, Inc.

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

## Local Reverb helper runtime

The helper links the official llama.cpp runtime and TTS runner from
`ggml-org/llama.cpp`, revision `18e1bd7e513971330432b4d0f5b217cf5237dbc1`.
It is adapted behind Desk's bounded stdin/output interface. The full runtime
and dependency notices are embedded in `reverb-tts-helper --license` and
included in the application resources as `reverb-third-party.txt`.

This notice covers **code**, not model weights. Reverb model weights have their
own **CC BY-NC 4.0** terms and are not included in the repository or application
bundle. The MIT code license does not grant commercial rights to those weights.

MIT License

Copyright (c) 2023-2026 The ggml authors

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

## Native accessibility adapter

The application-scoped AX actions and window/element traversal were adapted to Rust from the MIT reference at https://github.com/walidboulanouar/freefall (commit 67d375713405aab12cea4bc5eadab121d822af71, AX.swift and Executor.swift). The adapter has no process-event fallback and no separate runtime download.

MIT License

Copyright (c) 2026 Freefall contributors

## Persistent mode (apps/desktop/src-tauri/src/persistent.rs, persistent_tools.rs)

The state machine, budgets, round prompt, restore-as-paused rule, operator verification gate, wait and
read-only helper guardrails of "Tryb wytrwały" are a Rust port of an MIT-licensed persistent-mode extension.

MIT License

Copyright (c) 2026 MiaAI-Lab
Portions adapted from the dsh-persistent-mode project: Copyright (c) 2026 syc

## Coding-agent catalog (MIT)

The table of coding-agent CLIs in `apps/desktop/src-tauri/src/agent_catalog.rs`
(command names, aliases, launch commands, ACP arguments and per-agent
permission flags) is ported from an MIT-licensed project's agent launch data.

Copyright (c) 2026 Lovecast Inc.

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
