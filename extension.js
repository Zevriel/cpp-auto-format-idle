'use strict';

const vscode = require('vscode');
const { Lines } = require('./lines');
const { spacingEdits, isQuickInput } = require('./live');
const states = new Map();

function settings(document) {
    return vscode.workspace.getConfiguration('cppAutoFormat', document.uri);
}

function cancel(state) {
    clearTimeout(state.timer);
    state.timer = undefined;
    state.ready = false;
    state.generation++;
}

function close(document) {
    const state = states.get(document);
    if (state) cancel(state);
    states.delete(document);
}

function open(document) {
    close(document);
    if (document.isClosed || !['c', 'cpp'].includes(document.languageId) ||
        !settings(document).get('enabled', true)) return;
    states.set(document, { lines: new Lines(document), generation: 0, busy: false });
}

function schedule(document, state, quick = false) {
    cancel(state);
    if (!state.lines.pending.length || vscode.window.activeTextEditor?.document !== document) return;
    const delay = Number(settings(document).get('delay', 300));
    const wait = Number.isFinite(delay) ? Math.min(10000, Math.max(100, delay)) : 300;
    state.timer = setTimeout(() => {
        state.timer = undefined;
        state.ready = true;
        void run(document, state);
    }, quick ? 0 : wait);
}

function signature(edits) {
    return edits.map(({ range, text }) => JSON.stringify([
        range.start.line, range.start.character, range.end.line, range.end.character,
        text.replace(/\r\n?/g, '\n')
    ])).sort().join('\n');
}

function changed({ document, contentChanges, reason }) {
    const state = states.get(document);
    if (!state || !contentChanges.length) return;
    if (reason === vscode.TextDocumentChangeReason.Undo || reason === vscode.TextDocumentChangeReason.Redo) {
        open(document);
        return;
    }
    state.lines.record(contentChanges);
    // Never silence a time window: a real keystroke can arrive while edit()
    // is still resolving. Ignore just the transaction we submitted.
    if (state.expected && document.version === state.expected.version &&
        signature(contentChanges) === state.expected.signature) {
        state.lines.accept();
        state.expected = undefined;
        return;
    }
    const quick = isQuickInput(contentChanges) && settings(document).get('live', true);
    schedule(document, state, quick);
}

// A range provider can expand to a whole statement or a group of includes.
// Keep a crossing edit only when it preserves its complete exterior verbatim.
function boundedEdits(document, target, edits) {
    const first = document.offsetAt(target.start);
    const last = document.offsetAt(target.end);
    const result = [];
    const eol = document.eol === 2 ? '\r\n' : '\n';
    for (const { range, newText: replacement } of edits) {
        const newText = replacement.replace(/\r\n?|\n/g, eol);
        const from = document.offsetAt(range.start);
        const to = document.offsetAt(range.end);
        const original = document.getText(range);
        if (newText === original) continue;
        if (to < first || from > last || (to === first && from < first) || (from === last && to > last)) {
            // Do not apply half of a code move such as a sorted include.
            if (original.trim() || newText.trim()) return [];
            continue;
        }
        const left = Math.max(0, first - from);
        const right = Math.max(0, to - last);
        if (left + right > newText.length ||
            !newText.startsWith(original.slice(0, left)) ||
            !newText.endsWith(original.slice(original.length - right))) return [];
        const text = newText.slice(left, newText.length - right);
        const inner = new vscode.Range(left ? target.start : range.start, right ? target.end : range.end);
        if (document.getText(inner) !== text) result.push({ range: inner, text });
    }
    return result;
}

async function run(document, state) {
    if (state.busy || !state.ready || states.get(document) !== state) return;
    const editor = vscode.window.activeTextEditor;
    if (editor?.document !== document || document.isClosed) return;
    const { version } = document;
    const { generation } = state;
    const live = settings(document).get('live', true);
    const selecting = () => live && editor.selections.some(s => !s.isEmpty);
    const current = () => states.get(document) === state && !document.isClosed &&
        state.generation === generation && document.version === version &&
        vscode.window.activeTextEditor === editor && settings(document).get('enabled', true);
    state.ready = false;
    state.busy = true;
    try {
        if (selecting()) {
            state.selecting = true;
            return;
        }
        const options = {
            tabSize: typeof editor.options.tabSize === 'number' ? editor.options.tabSize : 4,
            insertSpaces: typeof editor.options.insertSpaces === 'boolean' ? editor.options.insertSpaces : true
        };
        const batch = [];
        for (const { start, end } of state.lines.ranges()) {
            if (!current()) return;
            const target = new vscode.Range(start, 0, end, document.lineAt(end).text.length);
            let edits;
            try {
                edits = await vscode.commands.executeCommand(
                    'vscode.executeFormatRangeProvider', document.uri, target, options
                );
            } catch (error) {
                if (!current()) return;
                console.warn('[cpp-auto-format] skipping one failed range:', error);
                continue;
            }
            if (!current()) return;
            // VS Code also returns undefined when a range is already formatted.
            // Finish the batch so clean ranges cannot block later keystrokes.
            if (!Array.isArray(edits) || edits.length === 0) continue;
            const safe = live
                ? spacingEdits(document, target, edits, vscode.Range)
                : boundedEdits(document, target, edits);
            for (const edit of safe) batch.push(edit);
        }
        if (!current()) return;
        if (selecting()) {
            state.selecting = true;
            return;
        }
        if (live) {
            // Check the latest caret positions, including movement during
            // the provider request. Let VS Code track all other positions.
            const carets = editor.selections.map(s => document.offsetAt(s.active));
            for (let i = batch.length - 1; i >= 0; i--) {
                const range = batch[i].range;
                const from = document.offsetAt(range.start);
                const to = document.offsetAt(range.end);
                if (carets.some(c => from <= c && c <= to)) batch.splice(i, 1);
            }
        }
        if (!batch.length) {
            state.lines.accept();
            return;
        }
        state.expected = { version: version + 1, signature: signature(batch) };
        const applied = await editor.edit(builder => {
            for (const { range, text } of batch) builder.replace(range, text);
        });
        if (!applied && current()) console.warn('[cpp-auto-format] editor rejected the edit');
    } catch (error) {
        if (current()) console.error('[cpp-auto-format] range formatting failed:', error);
    } finally {
        state.expected = undefined;
        state.busy = false;
        // The debounce may already have expired during a slow provider call.
        if (state.ready) void run(document, state);
    }
}

function deactivate() {
    for (const document of states.keys()) close(document);
}

function activate(context) {
    const { workspace, window } = vscode;
    workspace.textDocuments.forEach(open);
    context.subscriptions.push(
        workspace.onDidOpenTextDocument(open),
        workspace.onDidCloseTextDocument(close),
        workspace.onDidChangeTextDocument(changed),
        window.onDidChangeTextEditorSelection(({ textEditor, selections }) => {
            const document = textEditor.document;
            const state = states.get(document);
            if (!state || !state.lines.pending.length || textEditor !== window.activeTextEditor ||
                !settings(document).get('live', true)) return;
            if (selections.some(s => !s.isEmpty)) {
                cancel(state);
                state.selecting = true;
            } else if (state.selecting) {
                state.selecting = false;
                schedule(document, state);
            }
        }),
        window.onDidChangeActiveTextEditor(editor => {
            for (const [document, state] of states) {
                if (editor?.document === document) schedule(document, state);
                else cancel(state);
            }
        }),
        workspace.onDidChangeConfiguration(event => {
            if (!event.affectsConfiguration('cppAutoFormat')) return;
            for (const document of workspace.textDocuments) {
                if (!event.affectsConfiguration('cppAutoFormat', document.uri)) continue;
                const state = states.get(document);
                if (!state || !settings(document).get('enabled', true)) open(document);
                else schedule(document, state);
            }
        }),
        { dispose: deactivate }
    );
}

module.exports = { activate, deactivate };
