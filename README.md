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

## 中文使用说明

安装 Microsoft C/C++ 扩展和本扩展，打开 C 或 C++ 文件即可使用。修改一行代码后，默认停顿 300 毫秒就会请求排版。输入分号、右花括号或换行时会立即请求。无需先保存，写完仍要自行保存文件。

实时模式只调整修改行的空格和缩进，保留换行与空白行。选中文本时暂停，继续输入时丢弃过期结果。排版风格由当前格式化器和项目配置决定。语句未写完时，格式化器可能暂时不给出建议。

在设置中搜索 `cppAutoFormat`。用 `enabled` 开关插件，用 `delay` 调整等待时间。关闭 `live` 后，停顿时会使用允许换行的普通范围格式化。若之前装过其他发布者名下的本地版本，请先禁用旧副本，避免重复排版。

## Development

Run `npm test` with Node.js 20 or later. Set `CLANG_FORMAT` to the path of a clang-format executable to include integration tests. The editor tests simulate VS Code events.

Package locally with `vsce package --no-dependencies --allow-missing-repository --skip-license`.
