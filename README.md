# C++ Auto Format (Idle)

**Zevriel** · VS Code 1.80+ · C and C++

Format just the lines you edit, without saving. Live mode asks the active range formatter for suggestions, then applies spacing and indentation changes while keeping your line breaks.

## Try it

Install Microsoft C/C++ (`ms-vscode.cpptools`) and this extension. Open a C or C++ file and type the following line inside a function. Pause before adding the semicolon.

```cpp
int total=a+b
```

With a typical clang-format style, the line becomes

```cpp
int total = a + b
```

The default pause is 300 ms. Typing a semicolon, a closing brace or a newline requests formatting immediately. The formatter can take additional time or decline an incomplete statement. Project rules such as `.clang-format` still determine the spacing.

- Opening a file leaves existing code alone. Changes on separate lines are handled independently.
- A selection pauses live formatting. Undo and redo reset the baseline. If you keep typing, outdated results are discarded.
- The extension does not save files or correct C++ syntax. It calls VS Code’s range formatting service and has no telemetry of its own.

## Settings

Search for `cppAutoFormat` in VS Code settings.

| Setting | Default | Effect |
| --- | --- | --- |
| `cppAutoFormat.enabled` | `true` | Enable automatic formatting for C and C++ |
| `cppAutoFormat.live` | `true` | Limit changes to horizontal whitespace and enable immediate triggers. Turn off for ordinary range formatting after a pause |
| `cppAutoFormat.delay` | `300` | Pause in milliseconds, from 100 to 10000 |

If you used a local build with a different publisher, disable that copy before enabling this one. Your existing `cppAutoFormat` settings carry over. If you see two formatting passes, check VS Code’s on-type, paste and save settings.

## Development

Run `npm test` with Node.js 20 or later. Set `CLANG_FORMAT` to the path of a clang-format executable to include integration tests. The editor tests simulate VS Code events.

Package locally with `vsce package --no-dependencies --allow-missing-repository --skip-license`.
