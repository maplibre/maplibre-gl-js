import fs from 'fs';
import os from 'os';
import path from 'path';
import {execFileSync} from 'child_process';
import {parseArgs} from 'util';

/** The repository the shared render tests come from. */
const specRepository = 'https://github.com/maplibre/maplibre-style-spec';

/** Where the style spec repository keeps its render tests, `tests/` and `assets/` below it. */
const specRenderDir = 'test/integration/render';

/** Every render test of this repository, the shared ones under {@link sharedTestsDir} and the rest beside them. */
const renderTestsDir = 'test/integration/render/tests';

/**
 * The style spec's render tests, kept in its `static`, `runtime` and `placement` layout. The sync replaces
 * this folder whole, so a change made here is lost: a shared test is changed in the style spec repository.
 */
const sharedTestsDir = 'test/integration/render/tests/spec';

/**
 * The files the tests load through `local://` URLs. Other integration tests and the render tests of this
 * repository load from here too, so the style spec's assets are copied over it and nothing is removed.
 */
const assetsDir = 'test/integration/assets';

type Checkout = {
    /** The folder holding the style spec repository's files. */
    dir: string;
    /** The commit the files are at. */
    commit: string;
};

/**
 * Makes a shallow clone of the style spec repository at `ref` that holds only its render tests.
 */
function cloneSpec(ref: string): Checkout {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maplibre-style-spec-'));
    execFileSync('git', ['clone', '--depth', '1', '--filter=blob:none', '--sparse', '--branch', ref, specRepository, dir], {stdio: 'inherit'});
    execFileSync('git', ['sparse-checkout', 'set', specRenderDir], {cwd: dir, stdio: 'inherit'});
    return {dir, commit: headCommit(dir)};
}

function headCommit(dir: string): string {
    return execFileSync('git', ['rev-parse', 'HEAD'], {cwd: dir, encoding: 'utf8'}).trim();
}

/**
 * Copies the files and symbolic links under `source` into `target`, overwriting files `target` already
 * has and leaving the rest of it alone. A link is copied as a link, and one `target` already has is kept.
 */
function copyTree(source: string, target: string) {
    for (const entry of fs.readdirSync(source, {recursive: true, withFileTypes: true})) {
        const from = path.join(entry.parentPath, entry.name);
        const to = path.join(target, path.relative(source, from));
        if (entry.isDirectory()) {
            fs.mkdirSync(to, {recursive: true});
        } else if (entry.isSymbolicLink()) {
            if (!fs.existsSync(to)) fs.symlinkSync(fs.readlinkSync(from), to);
        } else {
            fs.mkdirSync(path.dirname(to), {recursive: true});
            fs.copyFileSync(from, to);
        }
    }
}

/**
 * Returns the ids of the render tests that are only in this repository, the folders below
 * {@link renderTestsDir} that hold a `style.json` and are outside {@link sharedTestsDir}.
 */
function findLocalTests(): string[] {
    return fs.globSync('**/style.json', {cwd: renderTestsDir, exclude: [`${path.relative(renderTestsDir, sharedTestsDir)}/**`]})
        .map(file => path.dirname(file).split(path.sep).join('/'))
        .sort();
}

/**
 * Returns the description of the pull request that brings in the tests of `commit`. It lists the tests
 * this repository has that the style spec does not, as candidates for moving there.
 *
 * The pull request is opened with the workflow's own token, and GitHub starts no workflows for what that
 * token does, so the description says how to start the tests by hand.
 */
function describeSync(commit: string, localTests: string[]): string {
    return [
        `Brings the render tests in \`${sharedTestsDir}\` and the assets in \`${assetsDir}\` up to date with ${specRepository}/commit/${commit}.`,
        '',
        'The tests do not start on their own for this pull request. To run them, close and reopen it, or run the Tests workflow on the `sync-render-tests` branch from the Actions tab.',
        '',
        'A failing test is fixed in a separate pull request: a fix to the renderer goes to this repository, and a change to the test or its expected image goes to the style spec. This branch is regenerated on the next run, so commits pushed to it are lost.',
        '',
        `<details><summary>${localTests.length} render tests are only in this repository</summary>`,
        '',
        ...localTests.map(id => `- \`${id}\``),
        '',
        '</details>',
        '',
    ].join('\n');
}

const {values} = parseArgs({
    options: {
        /** A local checkout of the style spec repository to copy from instead of cloning it. */
        spec: {type: 'string'},
        /** The branch or tag of the style spec repository to clone. */
        ref: {type: 'string', default: 'main'},
        /** A file to write the pull request description to. */
        summary: {type: 'string'},
    },
});

const checkout = values.spec ? {dir: values.spec, commit: headCommit(values.spec)} : cloneSpec(values.ref);

fs.rmSync(sharedTestsDir, {recursive: true, force: true});
copyTree(path.join(checkout.dir, specRenderDir, 'tests'), sharedTestsDir);
copyTree(path.join(checkout.dir, specRenderDir, 'assets'), assetsDir);

if (!values.spec) fs.rmSync(checkout.dir, {recursive: true, force: true});

const description = describeSync(checkout.commit, findLocalTests());
if (values.summary) fs.writeFileSync(values.summary, description);
console.log(description);
