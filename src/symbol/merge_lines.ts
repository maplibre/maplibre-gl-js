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
};

type FeatureLines = Map<SymbolFeature, MergedLine[]>;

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

function removeLine(output: FeatureLines, line: MergedLine) {
    const remainingLines = output.get(line.feature).filter(other => other !== line);
    output.delete(line.feature);
    if (remainingLines.length) output.set(line.feature, remainingLines);
}

function mergeFromRight(merged: MergedLine[], output: FeatureLines, rightIndex: Record<string, number>, leftKey: string, rightKey: string, line: MergedLine) {
    const i = rightIndex[leftKey];
    delete rightIndex[leftKey];
    rightIndex[rightKey] = i;

    const target = merged[i];
    target.last.next = line.first;
    target.last = line.last;
    removeLine(output, line);
    return i;
}

function mergeFromLeft(merged: MergedLine[], output: FeatureLines, leftIndex: Record<string, number>, leftKey: string, rightKey: string, line: MergedLine) {
    const i = leftIndex[rightKey];
    delete leftIndex[rightKey];
    leftIndex[leftKey] = i;

    const target = merged[i];
    line.last.next = target.first;
    target.first = line.first;
    removeLine(output, line);
    return i;
}

export function mergeLines(features: SymbolFeature[]): SymbolFeature[] {
    const leftIndex: Record<string, number> = {};
    const rightIndex: Record<string, number> = {};
    const merged: MergedLine[] = [];
    const output: FeatureLines = new Map();

    for (const feature of features) {
        const text = feature.text ? feature.text.toString() : null;
        const lines = feature.geometry.map(points => {
            const chunk: LineChunk = {points, next: null};
            return {feature, first: chunk, last: chunk};
        });
        output.set(feature, lines);

        if (!text) continue;

        // Only the first line of each feature is considered for merging.
        const line = lines[0];
        const leftKey = getKey(text, line),
            rightKey = getKey(text, line, true);

        if ((leftKey in rightIndex) && (rightKey in leftIndex) && (rightIndex[leftKey] !== leftIndex[rightKey])) {
            // found lines with the same text adjacent to both ends of the current line, merge all three
            const j = mergeFromLeft(merged, output, leftIndex, leftKey, rightKey, line);
            const i = mergeFromRight(merged, output, rightIndex, leftKey, rightKey, merged[j]);

            delete leftIndex[leftKey];
            delete rightIndex[rightKey];

            rightIndex[getKey(text, merged[i], true)] = i;

        } else if (leftKey in rightIndex) {
            // found mergeable line adjacent to the start of the current line, merge
            mergeFromRight(merged, output, rightIndex, leftKey, rightKey, line);

        } else if (rightKey in leftIndex) {
            // found mergeable line adjacent to the end of the current line, merge
            mergeFromLeft(merged, output, leftIndex, leftKey, rightKey, line);

        } else {
            // no adjacent lines, add as a new item
            const i = merged.push(line) - 1;
            leftIndex[leftKey] = i;
            rightIndex[rightKey] = i;
        }
    }

    const result: SymbolFeature[] = [];
    for (const [feature, lines] of output) {
        feature.geometry = lines.map(line => line.first.next ? joinChunks(line) : line.first.points);
        result.push(feature);
    }
    return result;
}
