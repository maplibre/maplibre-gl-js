import {readFileSync} from 'node:fs';
import {globSync} from 'glob';
import {JSDOM} from 'jsdom';
import {parseSync} from 'rolldown/utils';

const scriptTypes = new Set(['', 'module', 'text/javascript', 'application/javascript']);
const files = globSync('test/**/*.html', {
    ignore: ['**/node_modules/**', 'test/integration/bundler/*/**', 'test/integration/**/results*.html']
});

for (const file of files) {
    const document = JSDOM.fragment(readFileSync(file, 'utf8'));
    for (const script of document.querySelectorAll('script')) {
        if (script.src || !scriptTypes.has(script.type.toLowerCase())) continue;
        const {errors} = parseSync(file, script.textContent, {lang: 'js', sourceType: 'module', showSemanticErrors: true});
        for (const error of errors) {
            console.error(error.codeframe);
            process.exitCode = 1;
        }
    }
}
