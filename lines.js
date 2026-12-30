'use strict';

// Each span uses inclusive line numbers in the current document. Its delta
// is the net increase in line count since the last accepted baseline.
function updateSpans(pending, changes) {
    const parts = pending.map(({ start, end, delta }) => ({ start, end, delta, shift: 0 }));
    for (const { range, text } of changes) {
        const start = range.start.line;
        const end = range.end.line;
        const shift = (text.match(/\r\n?|\n/g) || []).length - (end - start);
        parts.push({ start, end, delta: shift, shift });
    }
    // All changes in one event refer to the same pre-edit document.
    parts.sort((a, b) => a.start - b.start);
    const merged = [];
    for (const part of parts) {
        const last = merged[merged.length - 1];
        if (last && part.start <= last.end) {
            last.end = Math.max(last.end, part.end);
            last.delta += part.delta;
            last.shift += part.shift;
        } else {
            merged.push(part);
        }
    }
    let offset = 0;
    return merged.map(({ start, end, delta, shift }) => {
        start += offset;
        offset += shift;
        return { start, end: end + offset, delta };
    });
}

class Lines {
    constructor(document) {
        this.document = document;
        this.base = document.getText().split(/\r\n?|\n/);
        this.pending = [];
    }

    record(changes) {
        this.pending = updateSpans(this.pending, changes);
    }

    ranges() {
        const ranges = [];
        let offset = 0;
        for (const span of this.pending) {
            let { start, end, delta } = span;
            let left = start - offset;
            offset += delta;
            let right = end - offset;
            const text = i => this.document.lineAt(i).text;
            // Pressing Enter or removing complete lines leaves a boundary
            // line in the event that usually did not change.
            while (start <= end && left <= right && text(start) === this.base[left]) {
                start++;
                left++;
            }
            while (start <= end && left <= right && text(end) === this.base[right]) {
                end--;
                right--;
            }
            for (let n = start; n <= end; n++) {
                const value = text(n);
                if (!value.trim() || (delta === 0 && value === this.base[left + n - start])) continue;
                const last = ranges[ranges.length - 1];
                if (last && last.end + 1 === n) last.end = n;
                else ranges.push({ start: n, end: n });
            }
        }
        return ranges;
    }

    accept() {
        // A line count change shifts subsequent baseline indices. Rebuild
        // once for structural edits, otherwise touch only the affected lines.
        if (this.pending.some(span => span.delta !== 0)) {
            this.base = this.document.getText().split(/\r\n?|\n/);
        } else {
            for (const { start, end } of this.pending) {
                for (let i = start; i <= end; i++) this.base[i] = this.document.lineAt(i).text;
            }
        }
        this.pending = [];
    }
}

module.exports = { Lines };
