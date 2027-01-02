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

type FeatureLines = Map<SymbolFeature, Set<MergedLine>>;

function getKey(label: string, line: MergedLine, onRight?: boolean) {
    const points = onRight ? line.last.points : line.first.points;
    const point = onRight ? points[points.length - 1] : points[0];
    return `${label}:${point.x}:${point.y}`;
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
    const lines = output.get(line.feature);
    lines.delete(line);
    if (!lines.size) output.delete(line.feature);
}

function mergeFromRight(output: FeatureLines, rightIndex: Record<string, MergedLine>, leftKey: string, rightKey: string, line: MergedLine) {
    const target = rightIndex[leftKey];
    delete rightIndex[leftKey];
    rightIndex[rightKey] = target;

    target.last.next = line.first;
    target.last = line.last;
    removeLine(output, line);
    return target;
}

function mergeFromLeft(output: FeatureLines, leftIndex: Record<string, MergedLine>, leftKey: string, rightKey: string, line: MergedLine) {
    const target = leftIndex[rightKey];
    delete leftIndex[rightKey];
    leftIndex[leftKey] = target;

    line.last.next = target.first;
    target.first = line.first;
    removeLine(output, line);
    return target;
}

/**
 * Joins lines that touch end to end and have the same text, so that labels are placed along one long line.
 * A joined line belongs to one of the features it was made from.
 *
 * @param features - the features to merge, whose geometry is replaced
 * @param getColorKey - identifies the color a feature's text is drawn in, lines are only joined when it is the same
 */
export function mergeLines(features: SymbolFeature[], getColorKey?: (feature: SymbolFeature) => string): SymbolFeature[] {
    const leftIndex: Record<string, MergedLine> = {};
    const rightIndex: Record<string, MergedLine> = {};
    const output: FeatureLines = new Map();

    for (const feature of features) {
        const text = feature.text ? feature.text.toString() : null;
        const lines = new Set<MergedLine>();
        for (const points of feature.geometry) {
            const chunk: LineChunk = {points, next: null};
            lines.add({feature, first: chunk, last: chunk});
        }
        output.set(feature, lines);

        if (!text) continue;

        const label = getColorKey ? `${text}:${getColorKey(feature)}` : text;

        for (const line of lines) {
            const leftKey = getKey(label, line),
                rightKey = getKey(label, line, true);

            if ((leftKey in rightIndex) && (rightKey in leftIndex) && (rightIndex[leftKey] !== leftIndex[rightKey])) {
                // found lines with the same text adjacent to both ends of the current line, merge all three
                const right = mergeFromLeft(output, leftIndex, leftKey, rightKey, line);
                const left = mergeFromRight(output, rightIndex, leftKey, rightKey, right);

                delete leftIndex[leftKey];
                delete rightIndex[rightKey];

                rightIndex[getKey(label, left, true)] = left;

            } else if (leftKey in rightIndex) {
                // found mergeable line adjacent to the start of the current line, merge
                mergeFromRight(output, rightIndex, leftKey, rightKey, line);

            } else if (rightKey in leftIndex) {
                // found mergeable line adjacent to the end of the current line, merge
                mergeFromLeft(output, leftIndex, leftKey, rightKey, line);

            } else {
                // no adjacent lines, add as a new item
                leftIndex[leftKey] = line;
                rightIndex[rightKey] = line;
            }
        }
    }

    const result: SymbolFeature[] = [];
    for (const [feature, lines] of output) {
        const geometry: Point[][] = [];
        for (const line of lines) {
            geometry.push(line.first.next ? joinChunks(line) : line.first.points);
        }
        feature.geometry = geometry;
        result.push(feature);
    }
    return result;
}
