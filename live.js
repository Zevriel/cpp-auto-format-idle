'use strict';

// Enter can include an automatic indent or two line breaks between braces.
function isQuickInput(changes) {
    return changes.length > 0 && changes.every(({ text }) =>
        text === ';' || text === '}' || /^(?:\r?\n[ \t]*){1,2}$/.test(text));
}

// Some providers return a whole line, others return single whitespace edits.
// Match non-whitespace characters exactly. Project only horizontal spacing,
// so an unfinished statement cannot be joined to its neighbor or rewrapped.
function spacingEdits(document, target, edits, Range) {
    const first = document.offsetAt(target.start);
    const last = document.offsetAt(target.end);
    const result = [];
    const ws = /[ \r\n\t]/;
    for (const { range, newText } of edits) {
        const base = document.offsetAt(range.start);
        if (base > last || document.offsetAt(range.end) < first) continue;
        const old = document.getText(range);
        if (old === newText) continue;
        let i = 0, j = 0;
        while (i < old.length || j < newText.length) {
            const a = i, b = j;
            while (i < old.length && ws.test(old[i])) i++;
            while (j < newText.length && ws.test(newText[j])) j++;
            if (old[i] !== newText[j]) return [];
            if (i !== a || j !== b) {
                const before = old.slice(a, i);
                const after = newText.slice(b, j);
                const x = before.lastIndexOf('\n'), y = after.lastIndexOf('\n');
                // A change in line structure must not delete the user's
                // newline or turn a wrap into accidental token concatenation.
                if (before !== after && (x >= 0) === (y >= 0) &&
                    before.split('\n').length === after.split('\n').length) {
                    const start = base + a + x + 1, end = base + i;
                    const text = after.slice(y + 1);
                    if (start >= first && end <= last && before.slice(x + 1) !== text &&
                        !text.includes('\r') && !before.slice(x + 1).includes('\r')) {
                        const from = document.positionAt(start), to = document.positionAt(end);
                        // A trailing space can be the start of the next word.
                        if (from.line === to.line && to.character < document.lineAt(to.line).text.length) {
                            result.push({ range: new Range(from, to), text });
                        }
                    }
                }
            }
            i++;
            j++;
        }
    }
    return result;
}

module.exports = { spacingEdits, isQuickInput };
