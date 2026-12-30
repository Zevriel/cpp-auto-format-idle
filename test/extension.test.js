'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

class Range {
    constructor(a, b, c, d) {
        this.start = typeof a === 'object' ? a : { line: a, character: b };
        this.end = typeof a === 'object' ? b : { line: c, character: d };
    }
}
const turn = () => new Promise(resolve => setImmediate(resolve));
const line = n => new Range(n, 0, n, 1);
const change = (range, text) => ({ range, text });

function setup(initial = 'a\nb\nc', languageId = 'cpp') {
    let text = initial, id = 0;
    const timers = new Map(), events = {}, requests = [], writes = [];
    const listen = name => fn => { events[name] = fn; return { dispose() {} }; };
    const config = { enabled: true, delay: 1500, live: false };
    const document = {
        languageId, version: 1, uri: 'file:///sample.cpp', isClosed: false,
        get lineCount() { return text.split('\n').length; },
        get eol() { return text.includes('\r\n') ? 2 : 1; },
        lineAt(n) { const s = text.split(/\r?\n/)[n]; assert.notEqual(s, undefined); return { text: s }; },
        getText(r) { return r ? text.slice(this.offsetAt(r.start), this.offsetAt(r.end)) : text; },
        offsetAt(p) {
            return text.split('\n').slice(0, p.line).reduce((sum, s) => sum + s.length + 1, p.character);
        },
        positionAt(offset) {
            const lines = text.slice(0, offset).split('\n');
            return { line: lines.length - 1, character: lines.at(-1).length };
        }
    };
    function edit(changes, reason) {
        const contentChanges = changes.map(({ range, text }) => {
            const rangeOffset = document.offsetAt(range.start);
            return { range, text, rangeOffset, rangeLength: document.offsetAt(range.end) - rangeOffset };
        }).sort((a, b) => b.rangeOffset - a.rangeOffset);
        for (const ch of contentChanges) {
            text = text.slice(0, ch.rangeOffset) + ch.text + text.slice(ch.rangeOffset + ch.rangeLength);
        }
        document.version++;
        events.change({ document, contentChanges, reason });
    }
    function apply(changes) {
        writes.push(changes);
        edit(changes);
        return Promise.resolve(true);
    }
    const editor = {
        document, selections: [], options: { tabSize: 2, insertSpaces: true },
        edit(fn) {
            const edits = [];
            fn({ replace: (r, s) => edits.push(change(r, s)) });
            return apply(edits);
        }
    };
    const api = {
        Range, TextDocumentChangeReason: { Undo: 1, Redo: 2 },
        WorkspaceEdit: class {
            edits = [];
            replace(uri, r, s) { this.edits.push(change(r, s)); }
        },
        window: { activeTextEditor: editor, onDidChangeActiveTextEditor: listen('focus'),
            onDidChangeTextEditorSelection: listen('selection') },
        workspace: {
            textDocuments: [document],
            getConfiguration: () => ({ get: (key, fallback) => config[key] ?? fallback }),
            onDidOpenTextDocument: listen('open'), onDidCloseTextDocument: listen('close'),
            onDidChangeTextDocument: listen('change'), onDidChangeConfiguration: listen('config'),
            applyEdit: ws => apply(ws.edits)
        },
        commands: {
            executeCommand(name, uri, r, opts) {
                assert.equal(name, 'vscode.executeFormatRangeProvider');
                assert.equal(opts.tabSize, 2);
                requests.push([r.start.line, r.end.line]);
                return env.provider(r);
            }
        }
    };
    const entry = process.env.TEST_BASELINE || path.resolve(__dirname, '../extension.js');
    const mod = { exports: {} };
    const load = createRequire(entry);
    new Function('require', 'module', 'setTimeout', 'clearTimeout', readFileSync(entry, 'utf8'))(
        key => key === 'vscode' ? api : load(key), mod,
        (fn, delay) => { timers.set(++id, { fn, delay }); return id; }, key => timers.delete(key)
    );
    const env = {
        edit, requests, writes, config, document, editor, events, timers, api,
        provider: () => [], deactivate: mod.exports.deactivate,
        focus(active) { api.window.activeTextEditor = active ? editor : undefined; events.focus?.(api.window.activeTextEditor); },
        async tick() {
            for (const [key, item] of [...timers]) {
                if (timers.delete(key)) item.fn();
            }
            await turn();
        }
    };
    mod.exports.activate({ subscriptions: [] });
    return env;
}

test('separate edits leave the intervening code alone', async () => {
    const e = setup();
    e.edit([change(line(0), 'A'), change(line(2), 'C')]);
    await e.tick();
    assert.deepEqual(e.requests, [[0, 0], [2, 2]]);
});

test('typing while a slow formatter is running never loses the last request', async () => {
    const e = setup();
    let finish;
    e.provider = () => new Promise(resolve => { finish = resolve; });
    e.edit([change(line(0), 'A')]);
    await e.tick();
    e.edit([change(line(0), 'B')]);
    await e.tick();
    e.provider = () => [{ range: line(0), newText: 'ok' }];
    finish([{ range: line(0), newText: 'stale' }]);
    await turn();
    await e.tick();
    assert.equal(e.document.getText(), 'ok\nb\nc');
    assert.equal(e.writes.length, 1);
    assert.equal(e.requests.length, 2);
});

test('undo and redo have no automatic follow-up edit', async () => {
    const e = setup();
    e.edit([change(line(0), 'A')], 1);
    await e.tick();
    e.edit([change(line(0), 'B')], 2);
    await e.tick();
    assert.deepEqual(e.requests, []);
});

test('closing a document cancels its timeout', () => {
    const e = setup();
    e.edit([change(line(0), 'A')]);
    e.document.isClosed = true;
    e.events.close(e.document);
    assert.equal(e.timers.size, 0);
});

test('reject a possible move of code across the selection as a unit', async () => {
    const e = setup();
    e.provider = () => [{ range: line(0), newText: 'Z' }, { range: line(1), newText: 'ok' }];
    e.edit([change(line(1), 'B')]);
    await e.tick();
    assert.equal(e.document.getText(), 'a\nB\nc');
    assert.equal(e.timers.size, 0);
});

test('allow indentation with a shared newline but skip whitespace outside the range', async () => {
    const e = setup('a\n    b\n    c');
    e.provider = () => [
        { range: new Range(0, 1, 1, 4), newText: '\n  ' },
        { range: new Range(1, 5, 2, 4), newText: '\n  ' }
    ];
    e.edit([change(new Range(1, 4, 1, 5), 'B')]);
    await e.tick();
    assert.equal(e.document.getText(), 'a\n  B\n    c');
    assert.equal(e.timers.size, 0);
});


test('blank Enter, deleting a whole line and reverted text do not reformat existing code', async () => {
    const e = setup();
    e.edit([change(new Range(0, 1, 0, 1), '\n    ')]);
    await e.tick();
    e.edit([change(new Range(1, 0, 2, 0), '')]);
    await e.tick();
    e.edit([change(line(0), 'A')]);
    e.edit([change(line(0), 'a')]);
    await e.tick();
    assert.deepEqual(e.requests, []);
});

test('C files, mixed multiline paste and line shifts', async () => {
    const e = setup('a\nb\nc\nd\ne', 'c');
    e.edit([change(line(4), 'E')]);
    e.edit([change(new Range(1, 0, 2, 0), ''), change(line(0), 'a\nA\n \nB')]);
    await e.tick();
    assert.deepEqual(e.requests, [[1, 1], [3, 3], [6, 6]]);
    e.edit([change(line(4), 'C'), change(line(5), 'D')]);
    await e.tick();
    assert.deepEqual(e.requests.at(-1), [4, 5]);
});

test('switching away drops an in-flight result, switching back resumes', async () => {
    const e = setup();
    e.provider = () => {
        e.focus(false);
        return [{ range: line(0), newText: 'stale' }];
    };
    e.edit([change(line(0), 'A')]);
    await e.tick();
    assert.equal(e.writes.length, 0);
    e.focus(true);
    e.provider = () => [{ range: line(0), newText: 'ok' }];
    await e.tick();
    assert.equal(e.document.getText(), 'ok\nb\nc');
});

test('disable and re-enable start a new baseline, delay updates reset the debounce', async () => {
    const e = setup();
    e.edit([change(line(0), 'A')]);
    e.config.enabled = false;
    e.events.config({ affectsConfiguration: () => true });
    e.edit([change(line(2), 'C')]);
    await e.tick();
    assert.equal(e.requests.length, 0);
    e.config.enabled = true;
    e.events.config({ affectsConfiguration: () => true });
    e.edit([change(line(1), 'B')]);
    assert.equal([...e.timers.values()][0].delay, 1500);
    e.config.delay = 1;
    e.events.config({ affectsConfiguration: () => true });
    assert.equal([...e.timers.values()][0].delay, 100);
    await e.tick();
    assert.deepEqual(e.requests, [[1, 1]]);
});

test('does not affect other languages or format on open', async () => {
    const e = setup('a', 'javascript');
    e.edit([change(line(0), 'A')]);
    await e.tick();
    assert.equal(e.requests.length, 0);
    const c = setup();
    await c.tick();
    assert.equal(c.requests.length, 0);
});

test('deactivation invalidates an outstanding request', async () => {
    const e = setup();
    e.provider = () => {
        e.deactivate();
        return [{ range: line(0), newText: 'late' }];
    };
    e.edit([change(line(0), 'A')]);
    await e.tick();
    assert.equal(e.writes.length, 0);
});

test('a keystroke immediately after a formatter edit is preserved', async () => {
    const e = setup();
    const original = e.editor.edit;
    e.editor.edit = fn => {
        const result = original(fn);
        e.edit([change(line(2), 'C')]);
        return result;
    };
    e.provider = () => [{ range: line(0), newText: 'ok' }];
    e.edit([change(line(0), 'A')]);
    await e.tick();
    e.provider = () => [];
    await e.tick();
    assert.deepEqual(e.requests, [[0, 0], [2, 2]]);
    assert.equal(e.document.getText(), 'ok\nb\nC');
});

test('real clang-format, two non-adjacent ranges, UTF-8 and preserved neighboring line',
    { skip: !process.env.CLANG_FORMAT }, async () => {
        const { execFileSync } = require('node:child_process');
        const e = setup('// 中文\nvoid f() {\n    int   x=  42;\n    int   y=  13;\n}\n\nint   z=1;\n');
        e.provider = r => {
            const input = Buffer.from(e.document.getText());
            const xml = execFileSync(process.env.CLANG_FORMAT,
                ['-style=LLVM', '-output-replacements-xml', '-lines=' + (r.start.line + 1) + ':' + (r.end.line + 1)],
                { input, encoding: 'utf8' });
            const pos = n => e.document.positionAt(input.subarray(0, n).toString().length);
            return [...xml.matchAll(/<replacement offset='(\d+)' length='(\d+)'>(.*?)<\/replacement>/gs)]
                .map(([, offset, length, value]) => ({
                    range: new Range(pos(+offset), pos(+offset + +length)),
                    newText: value.replaceAll('&#10;', '\n').replaceAll('&#13;', '\r')
                }));
        };
        e.edit([change(new Range(2, 14, 2, 16), '99'), change(new Range(6, 8, 6, 9), '5')]);
        await e.tick();
        assert.equal(e.document.getText(), '// 中文\nvoid f() {\n  int x = 99;\n    int   y=  13;\n}\n\nint z = 5;\n');
        assert.equal(e.writes.length, 1);
        assert.equal(e.timers.size, 0);
    });


function setupLive(initial = '') {
    const env = setup(initial);
    delete env.config.delay;
    delete env.config.live;
    env.caret = (...positions) => {
        env.editor.selections = positions.map(([line, character]) => ({
            isEmpty: true, active: { line, character }
        }));
        env.events.selection({ textEditor: env.editor, selections: env.editor.selections });
    };
    env.insert = (row, col, value) => env.edit([change(new Range(row, col, row, col), value)]);
    env.wait = () => [...env.timers.values()].map(timer => timer.delay);
    return env;
}

test('live mode defaults, quick keys, paste, custom delay and cancellation', async () => {
    const e = setupLive();
    const properties = require('../package.json').contributes.configuration.properties;
    assert.equal(properties['cppAutoFormat.delay'].default, 300);
    assert.equal(properties['cppAutoFormat.live'].default, true);
    e.insert(0, 0, 'x');
    assert.deepEqual(e.wait(), [300]);
    e.insert(0, 1, ';');
    assert.deepEqual(e.wait(), [0]);
    e.config.delay = 550;
    e.insert(0, 2, 'y');
    assert.deepEqual(e.wait(), [550]);
    e.insert(0, 3, '}');
    assert.deepEqual(e.wait(), [0]);
    e.insert(0, 4, '\n    ');
    assert.deepEqual(e.wait(), [0]);
    e.insert(1, 4, 'int a=1;');
    assert.deepEqual(e.wait(), [550]);
    e.config.live = false;
    e.insert(1, 12, ';');
    assert.deepEqual(e.wait(), [550]);
    await e.tick();
    assert.equal(e.requests.length, 1);
});

test('whole-line provider edits are split into local spacing edits around the caret', async () => {
    const e = setupLive();
    e.insert(0, 0, 'int item=1+2 ');
    e.caret([0, 6]);
    e.provider = range => [{ range, newText: 'int item = 1 + 2' }];
    await e.tick();
    assert.equal(e.document.getText(), 'int item = 1 + 2 ');
    assert.equal(e.writes[0].length, 4);
    assert.ok(e.writes[0].every(({range}) => range.start.character > 6));
    assert.deepEqual(e.wait(), []);
});

test('multiple carets protect the whitespace currently being typed', async () => {
    const e = setupLive();
    e.insert(0, 0, 'a   =b+c');
    e.caret([0, 2], [0, 5]);
    e.provider = range => [{ range, newText: 'a = b + c' }];
    await e.tick();
    assert.equal(e.document.getText(), 'a   =b + c');
});

test('active selection defers a pending edit and resumes after release', async () => {
    const e = setupLive();
    e.insert(0, 0, 'a=b');
    e.editor.selections = [{ isEmpty: false }];
    e.events.selection({ textEditor: e.editor, selections: e.editor.selections });
    e.provider = range => [{ range, newText: 'a = b' }];
    await e.tick();
    assert.deepEqual(e.requests, []);
    e.caret([0, 3]);
    await e.tick();
    assert.equal(e.document.getText(), 'a = b');
});

test('live mode rejects token changes, even mixed with valid whitespace', async () => {
    const e = setupLive();
    e.insert(0, 0, 'int x=2');
    e.provider = range => [{ range, newText: 'int x = 3;' }];
    await e.tick();
    assert.equal(e.writes.length, 0);
});

test('stale formatter responses must not replace more recent typing', async () => {
    const e = setupLive();
    let finish;
    e.insert(0, 0, 'a=b');
    e.provider = range => new Promise(resolve => { finish = () => resolve([{ range, newText: 'a = b' }]); });
    await e.tick();
    e.insert(0, 3, '+c');
    e.caret([0, 5]);
    e.provider = range => [{ range, newText: 'a = b + c' }];
    await e.tick();
    finish();
    await turn();
    assert.equal(e.document.getText(), 'a = b + c');
    assert.equal(e.writes.length, 1);
});

function useClang(e, style = 'Microsoft') {
    const { execFileSync } = require('node:child_process');
    e.provider = range => {
        const input = Buffer.from(e.document.getText());
        const xml = execFileSync(process.env.CLANG_FORMAT, [
            '-style=' + style, '-output-replacements-xml',
            '-lines=' + (range.start.line + 1) + ':' + (range.end.line + 1)
        ], { input, encoding: 'utf8' });
        const pos = n => e.document.positionAt(input.subarray(0, n).toString().length);
        return [...xml.matchAll(/<replacement offset='(\d+)' length='(\d+)'>(.*?)<\/replacement>/gs)]
            .map(([, offset, length, value]) => ({
                range: new Range(pos(+offset), pos(+offset + +length)),
                newText: value.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
                    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
            }));
    };
}

for (const [raw, expected] of [
    ['int a=1+2', 'int a = 1 + 2'],
    ['if(a>0)', 'if (a > 0)'],
    ['int a=1+', 'int a = 1 +'],
    ['int a=1+2 ', 'int a = 1 + 2 '],
    ['int a=1+2;', 'int a = 1 + 2;'],
    ['const char*s="x+y";', 'const char *s = "x+y";']
]) {
    test('live clang-format on CRLF with caret at end: ' + JSON.stringify(raw),
        { skip: !process.env.CLANG_FORMAT }, async () => {
            const e = setupLive('// 中文\r\nvoid f() {\r\n    \r\n}\r\n');
            useClang(e);
            e.insert(2, 4, raw);
            e.caret([2, 4 + raw.length]);
            await e.tick();
            assert.equal(e.document.getText(), '// 中文\r\nvoid f() {\r\n    ' + expected + '\r\n}\r\n');
            assert.deepEqual(e.wait(), []);
        });
}

test('live clang-format on Enter preserves blank line indentation and neighbor',
    { skip: !process.env.CLANG_FORMAT }, async () => {
        const e = setupLive('void f() {\n    \n    int    y=3;\n}');
        useClang(e);
        e.insert(1, 4, 'int a=1+2');
        e.insert(1, 13, '\n    ');
        e.caret([2, 4]);
        assert.deepEqual(e.wait(), [0]);
        await e.tick();
        assert.equal(e.document.getText(), 'void f() {\n    int a = 1 + 2\n    \n    int    y=3;\n}');
    });

test('type one character at a time, pausing after every key, then continue after autoformat',
    { skip: !process.env.CLANG_FORMAT }, async () => {
        const e = setupLive('void f() {\r\n    \r\n}\r\n');
        useClang(e);
        for (const letter of 'int a=1+2;') {
            const column = e.document.lineAt(1).text.length;
            e.insert(1, column, letter);
            e.caret([1, column + 1]);
            assert.deepEqual(e.wait(), [letter === ';' ? 0 : 300]);
            await e.tick();
            if (letter === '2') assert.equal(e.document.lineAt(1).text, '    int a = 1 + 2');
            if (letter === ' ') assert.equal(e.document.lineAt(1).text, '    int ');
        }
        assert.equal(e.document.getText(), 'void f() {\r\n    int a = 1 + 2;\r\n}\r\n');
    });

test('automatic closing parenthesis and an unfinished if condition',
    { skip: !process.env.CLANG_FORMAT }, async () => {
        const e = setupLive('void f() {\n    if()\n}');
        useClang(e);
        e.insert(1, 7, 'a>0');
        e.caret([1, 10]);
        await e.tick();
        assert.equal(e.document.lineAt(1).text, '    if (a > 0)');
    });

test('normalizes indentation without changing neighboring CRLF lines',
    { skip: !process.env.CLANG_FORMAT }, async () => {
        const e = setupLive('void f() {\r\n\r\n    int    y=3;\r\n}\r\n');
        useClang(e);
        e.insert(1, 0, 'int x=42;');
        e.caret([1, 9]);
        await e.tick();
        assert.equal(e.document.getText(), 'void f() {\r\n    int x = 42;\r\n    int    y=3;\r\n}\r\n');
    });


test('VS Code no-op before a modified range must not stall subsequent typing', async () => {
    const e = setupLive();
    e.provider = range => range.start.line === 0 ? undefined :
        [{ range, newText: e.document.lineAt(range.start.line).text.replace('=', ' = ') }];
    e.insert(0, 0, '#include <iostream>\n\nint a=1;');
    await e.tick();
    assert.equal(e.document.getText(), '#include <iostream>\n\nint a = 1;');
    e.insert(2, 10, '\nint b=2;');
    await e.tick();
    assert.equal(e.document.lineAt(3).text, 'int b = 2;');
    assert.deepEqual(e.requests, [[0,0], [2,2], [3,3]]);
});

test('no edits for the last range must not discard earlier edits', async () => {
    const e = setupLive();
    e.provider = range => range.start.line === 0 ?
        [{ range, newText: 'int a = 1;' }] : undefined;
    e.insert(0, 0, 'int a=1;\n\n// comment');
    await e.tick();
    assert.equal(e.document.getText(), 'int a = 1;\n\n// comment');
    assert.equal(e.writes.length, 1);
});

test('a single no-op edit is cleared even in ordinary range mode', async () => {
    const e = setup();
    e.provider = () => undefined;
    e.edit([change(line(0), 'A')]);
    await e.tick();
    e.edit([change(line(2), 'C')]);
    await e.tick();
    assert.deepEqual(e.requests, [[0, 0], [2, 2]]);
});

test('a failed provider on one range cannot block the remaining ranges', async () => {
    const e = setupLive();
    e.provider = range => {
        if (range.start.line === 0) throw new Error('simulated provider error');
        return [{ range, newText: 'int a = 1;' }];
    };
    e.insert(0, 0, '// comment\n\nint a=1;');
    await e.tick();
    assert.equal(e.document.lineAt(2).text, 'int a = 1;');
});

test('C++ regression: include, using, two blocks and an unfinished line with real clang-format',
    { skip: !process.env.CLANG_FORMAT }, async () => {
        const e = setupLive();
        useClang(e, '{BasedOnStyle: LLVM, IndentWidth: 4, TabWidth: 4, UseTab: Never, ColumnLimit: 0, ' +
            'BreakBeforeBraces: Attach, AllowShortFunctionsOnASingleLine: None, ' +
            'AllowShortIfStatementsOnASingleLine: Never, AllowShortLoopsOnASingleLine: false, ' +
            'AllowShortBlocksOnASingleLine: Never, NamespaceIndentation: None}');
        const clang = e.provider;
        // VS Code returns undefined when no provider produced a nonempty array.
        e.provider = r => {
            const edits = clang(r);
            return edits.length ? edits : undefined;
        };
        e.insert(0, 0, '#include <bits/stdc++.h>\n\nusing namespace std;\n\n' +
            'void visit(int arr[],int n){\n    for(int i=1;i<n;++i){\n        \n    }\n}\n\n' +
            'int main() {\n    return 0;\n}\n');
        await e.tick();
        assert.equal(e.document.lineAt(5).text, '    for (int i = 1; i < n; ++i) {');
        e.insert(6, 8, 'int a=1+2');
        e.caret([6, 17]);
        await e.tick();
        assert.equal(e.document.lineAt(6).text, '        int a = 1 + 2');
    });
