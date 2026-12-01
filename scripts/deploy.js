const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const releaseFiles = [
    'package.json', 'package-lock.json', 'js/changelog.js', 'index.html',
    'admin.html', 'docs/CHANGELOG.md', 'docs/project-architecture.md'
];
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function nextVersion(current, target) {
    if (!semver.test(current)) throw new Error('目前版號格式錯誤');
    if (semver.test(target)) {
        const before = current.split('.').map(Number);
        const after = target.split('.').map(Number);
        const changed = after.findIndex((value, i) => value !== before[i]);
        if (changed < 0 || after[changed] < before[changed]) throw new Error('新版號必須大於目前版號');
        return target;
    }
    const index = ['major', 'minor', 'patch'].indexOf(target);
    if (index < 0) throw new Error('請指定 major、minor、patch 或 X.Y.Z');
    const parts = current.split('.').map(Number);
    parts[index]++;
    return parts.map((value, i) => i > index ? 0 : value).join('.');
}

function replaceRequired(source, pattern, replacement) {
    if (!source.match(pattern)) throw new Error('找不到版號欄位 ' + pattern);
    return source.replace(pattern, replacement);
}

function prepare(target, message) {
    const pkg = JSON.parse(read('package.json'));
    const lock = JSON.parse(read('package-lock.json'));
    const version = nextVersion(pkg.version, target);
    const today = new Date().toISOString().slice(0, 10);
    pkg.version = lock.version = lock.packages[''].version = version;
    const changes = new Map([
        ['package.json', JSON.stringify(pkg, null, 2) + '\n'],
        ['package-lock.json', JSON.stringify(lock, null, 2) + '\n'],
        ['js/changelog.js', replaceRequired(read('js/changelog.js'), /const CURRENT_VERSION = '[^']+';/, "const CURRENT_VERSION = '" + version + "';")]
    ]);
    for (const file of ['index.html', 'admin.html']) {
        let html = read(file).replace(/((?:src|href)="(?:js|css)\/[^"?]+\.(?:js|css))(?:\?v=[^"]+)?"/g, '$1?v=' + version + '"');
        if (file === 'index.html') html = replaceRequired(html, /(id="app-version"[^>]*>)v[\d.]+/, '$1v' + version);
        changes.set(file, html);
    }
    const entry = '## [' + version + '] - ' + today + '\n\n### 🔧 優化與修正\n\n* ' + message + '\n\n';
    changes.set('docs/CHANGELOG.md', replaceRequired(read('docs/CHANGELOG.md'), /^## \[/m, () => entry + '## ['));
    changes.set('docs/project-architecture.md', read('docs/project-architecture.md')
        .replace(/目前版本：v[\d.]+/, '目前版本：v' + version)
        .replace(/本文件最後更新：[\d-]+/, '本文件最後更新：' + today));
    for (const [file, value] of changes) fs.writeFileSync(path.join(root, file), value);
    return version;
}

function snapshot(version) {
    const backups = path.join(root, 'backups');
    fs.mkdirSync(backups, { recursive: true });
    if (fs.realpathSync(backups) !== path.join(fs.realpathSync(root), 'backups')) throw new Error('備份目錄指向工作區外');
    const dest = path.join(backups, 'v' + version + '_snapshot');
    fs.mkdirSync(dest);
    // The archive contains exactly the files in the release commit, including binary assets.
    const archive = path.join(dest, 'release.tar');
    git('archive', '--format=tar', '-o', archive, 'HEAD');
    execFileSync('tar', ['-xf', 'release.tar'], { cwd: dest });
    fs.unlinkSync(archive);

    if (process.argv.includes('--keep-snapshots')) return;
    const snapshots = fs.readdirSync(backups, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && /^v\d+\.\d+\.\d+_snapshot$/.test(entry.name))
        .map(entry => path.join(backups, entry.name))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    for (const old of snapshots.slice(5)) {
        if (old === dest || fs.realpathSync(old) !== old || path.dirname(old) !== backups) continue;
        fs.rmSync(old, { recursive: true });
    }
}

try {
    const target = process.argv[2] || 'patch';
    const message = process.argv[3]?.trim() || '白板維護更新';
    const pending = git('status', '--porcelain', '--', ...releaseFiles);
    if (pending) throw new Error('請先提交版號檔案內既有的修改，再建立發佈版本。');
    const version = prepare(target, message);
    git('diff', '--check', 'HEAD', '--', ...releaseFiles);
    git('add', '--', ...releaseFiles);
    console.log(git('commit', '--only', '-m', 'chore(release): publish v' + version + ' - ' + message, '--', ...releaseFiles));
    snapshot(version);
    git('push');
    console.log('[Deploy] 已推送 v' + version + '，提交 ' + git('rev-parse', '--short', 'HEAD'));
} catch (error) {
    console.error('[Deploy] 發佈中止：' + error.message);
    process.exitCode = 1;
}
