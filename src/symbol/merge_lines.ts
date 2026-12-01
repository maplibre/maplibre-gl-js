import type Point from '@mapbox/point-geometry';
import type {SymbolFeature} from '../data/bucket/symbol_bucket.ts';

type LineChunk = {
    points: Point[];
    next: LineChunk | null;
};

type MergedLine = {
    feature: SymbolFeature;
    first: LineChunk;
    last: LineChunk;
    /**
     * Whether the feature's first line has been joined onto another entry's chain. The feature then labels only the
     * lines after its first, and is dropped if it has none.
     */
    absorbed: boolean;
    /**
     * The entry's latest position in the merged list. An entry moves to the end of the list when it is absorbed, so
     * that its remaining lines are labelled after the features merged before it, and any earlier position is stale.
     */
    position: number;
};

function getKey(text: string, line: MergedLine, onRight?: boolean) {
    const points = onRight ? line.last.points : line.first.points;
    const point = onRight ? points[points.length - 1] : points[0];
    return `${text}:${point.x}:${point.y}`;
}

function joinChunks(line: MergedLine): Point[] {
    const first = line.first.points;
    let length = first.length;
    for (let chunk = line.first.next; chunk; chunk = chunk.next) {
        length += chunk.points.length - 1;
    }

    const points = new Array<Point>(length);
    for (let i = 0; i < first.length; i++) {
        points[i] = first[i];
    }

    let at = first.length;
    for (let chunk = line.first.next; chunk; chunk = chunk.next) {
        const from = chunk.points;
        for (let i = 1; i < from.length; i++) {
            points[at++] = from[i];
        }
    }
    return points;
}

/** Appends `line` to the end of the merged list and returns its position there. */
function pushLine(merged: MergedLine[], line: MergedLine): number {
    line.position = merged.push(line) - 1;
    return line.position;
}

/** Joins `line` onto the end of the chain that ends where it starts, and records `line` as absorbed. */
function mergeFromRight(merged: MergedLine[], rightIndex: Record<string, number>, leftKey: string, rightKey: string, line: MergedLine) {
    const i = rightIndex[leftKey];
    delete rightIndex[leftKey];
    rightIndex[rightKey] = i;

    const target = merged[i];
    target.last.next = line.first;
    target.last = line.last;

    line.absorbed = true;
    pushLine(merged, line);
    return i;
}

/** Joins `line` onto the start of the chain that starts where it ends, and records `line` as absorbed. */
function mergeFromLeft(merged: MergedLine[], leftIndex: Record<string, number>, leftKey: string, rightKey: string, line: MergedLine) {
    const i = leftIndex[rightKey];
    delete leftIndex[rightKey];
    leftIndex[leftKey] = i;

    const target = merged[i];
    line.last.next = target.first;
    target.first = line.first;

    line.absorbed = true;
    pushLine(merged, line);
    return i;
}

/**
 * Returns the lines a feature is labelled along: its joined chain in place of its first line, or only the lines after
 * its first when that line has been joined onto another feature's chain.
 */
function placementLines(line: MergedLine): Point[][] {
    const geometry = line.feature.geometry;
    if (line.absorbed) return geometry.slice(1);
    if (!line.first.next) return geometry;
    return [joinChunks(line), ...geometry.slice(1)];
}

/**
 * Joins the first lines of features that carry the same text and meet end to end, so that a label can be placed along
 * the whole run rather than on each short segment.
 *
 * Each feature keeps its `geometry` for style expressions to evaluate against; the joined lines are set as its
 * `lines`. Only the first line of a feature takes part in joining, and a feature whose first line has been joined onto
 * another is labelled along its remaining lines.
 */
export function mergeLines(features: SymbolFeature[]): SymbolFeature[] {
    const leftIndex: Record<string, number> = {};
    const rightIndex: Record<string, number> = {};
    const merged: MergedLine[] = [];

    for (const feature of features) {
        const text = feature.text ? feature.text.toString() : null;

        const chunk: LineChunk = {points: feature.geometry[0], next: null};
        const line: MergedLine = {feature, first: chunk, last: chunk, absorbed: false, position: -1};

        if (!text) {
            pushLine(merged, line);
            continue;
        }

        const leftKey = getKey(text, line),
            rightKey = getKey(text, line, true);

        if ((leftKey in rightIndex) && (rightKey in leftIndex) && (rightIndex[leftKey] !== leftIndex[rightKey])) {
            // found lines with the same text adjacent to both ends of the current line, merge all three
            const j = mergeFromLeft(merged, leftIndex, leftKey, rightKey, line);
            const i = mergeFromRight(merged, rightIndex, leftKey, rightKey, merged[j]);

            delete leftIndex[leftKey];
            delete rightIndex[rightKey];

            rightIndex[getKey(text, merged[i], true)] = i;

        } else if (leftKey in rightIndex) {
            // found mergeable line adjacent to the start of the current line, merge
            mergeFromRight(merged, rightIndex, leftKey, rightKey, line);

        } else if (rightKey in leftIndex) {
            // found mergeable line adjacent to the end of the current line, merge
            mergeFromLeft(merged, leftIndex, leftKey, rightKey, line);

        } else {
            // no adjacent lines, add as a new item
            const i = pushLine(merged, line);
            leftIndex[leftKey] = i;
            rightIndex[rightKey] = i;
        }
    }

    const result: SymbolFeature[] = [];
    for (let position = 0; position < merged.length; position++) {
        const line = merged[position];
        if (line.position !== position) continue;

        const lines = placementLines(line);
        if (line.absorbed && !lines.length) continue;
        line.feature.lines = lines;
        result.push(line.feature);
    }
    return result;
}
