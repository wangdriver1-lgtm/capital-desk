"""Build the local x64 edition from explicitly selected runtimes and vendor files."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile, ZIP_DEFLATED

import comtypes

root = Path(__file__).resolve().parents[1]
os.chdir(root)
sdk = Path(json.loads(Path('.data/broker-config.json').read_text(encoding='utf-8-sig'))['dll']).parent
python = Path(sys.base_prefix)
node = Path(shutil.which('node.exe')).parent
compiler = Path(os.environ['WINDIR']) / 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
archive = Path('.data/portable.zip')
target = root.parent / 'CapitalDesk-Portable.exe'

with ZipFile(archive, 'w', ZIP_DEFLATED, compresslevel=5) as out:
    for name in ['server', 'web-update', 'broker-auth', 'auth', 'market-data', 'market-universe',
                 'volume-monitor', 'quote-workers', 'market-open-scheduler', 'monitor-preferences', 'paper-trading']:
        out.write(name + '.mjs')
    for path in Path('dist').iterdir():
        if path.suffix in ('.html', '.css', '.js'):
            out.write(path)
    out.write('bridge.py')
    for name in ['blocked.manifest', 'portable-check.py']:
        out.write(Path('scripts') / name, name)
    for name in ['SKCOM', 'CTSecuritiesATL', 'libsolclient_64', 'SecuCompx64',
                 'SKProxyLIB', 'SKTradeLib', 'SKWebCALib']:
        out.write(sdk / (name+'.dll'), 'sdk/'+name+'.dll')
    for name in ['mfc100.dll', 'mfc100cht.dll', 'mfc100enu.dll', 'msvcp100.dll', 'msvcr100.dll']:
        out.write(Path(os.environ['WINDIR']) / 'System32' / name, 'sdk/'+name)
    out.write(node/'node.exe', 'node.exe')
    for lib in node.glob('*.dll'):
        out.write(lib, lib.name)
    version = 'python%d%d' % sys.version_info[:2]
    for name in ['python.exe', version+'.dll', 'python3.dll', 'vcruntime140.dll',
                 'vcruntime140_1.dll', 'LICENSE.txt']:
        out.write(python/name, 'python/'+name)
    out.writestr('python/'+version+'._pth', '.\n..\nLib\nDLLs\n')
    for name in ['_ctypes.pyd', 'libffi-8.dll', '_socket.pyd', 'select.pyd',
                 '_decimal.pyd', 'unicodedata.pyd', '_bz2.pyd', '_lzma.pyd']:
        out.write(python/'DLLs'/name, 'python/DLLs/'+name)
    for path in (python/'Lib').rglob('*.py'):
        relative = path.relative_to(python/'Lib')
        if not set(relative.parts).intersection({'site-packages','test','tests','ensurepip','idlelib','tkinter','turtledemo','venv'}):
            out.write(path, 'python/Lib/'+relative.as_posix())
    package = Path(comtypes.__file__).parent
    for path in package.rglob('*.py'):
        relative = path.relative_to(package)
        if relative.parts[0] not in ('test','gen'):
            out.write(path, 'python/Lib/comtypes/'+relative.as_posix())
    out.writestr('python/Lib/comtypes/gen/__init__.py', '')
    for license_file in package.parent.glob('comtypes-*.dist-info/licenses/LICENSE*'):
        out.write(license_file, 'python/Lib/comtypes/'+license_file.name)

if '--desktop' in sys.argv:
    with tempfile.TemporaryDirectory(dir=root/'.data') as work:
        stage = Path(work)
        app = stage/'app'
        with ZipFile(archive) as payload:
            for entry in payload.namelist():
                if entry in ('portable-check.py', 'blocked.manifest'):
                    continue
                payload.extract(entry, stage if entry.startswith('sdk/') else app)
        shutil.copyfile('.data/node-LICENSE.txt', app/'node-LICENSE.txt')
        subprocess.run([compiler, '/nologo', '/platform:x64', '/target:winexe', '/optimize+',
                        '/codepage:65001', '/r:System.Windows.Forms.dll',
                        '/out:'+str(app/'CapitalDesk.exe'), Path('scripts')/'Desktop.cs'], check=True)
        for flags in [[], ['/DBundled']]:
            subprocess.run([root/'.data/inno/ISCC.exe', '/Qp', '/DStage='+work,
                            *flags, 'scripts/desktop.iss'], check=True)
    sys.exit(0)

subprocess.run([compiler, '/nologo', '/platform:x64', '/optimize+', '/codepage:65001',
                '/r:System.IO.Compression.dll', '/r:System.IO.Compression.FileSystem.dll',
                '/resource:'+str(archive)+',workspace.zip', '/out:'+str(target),
                Path('scripts') / 'Portable.cs'], check=True)
print(target.name, target.stat().st_size)
