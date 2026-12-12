"""Bundle the runtime that cef-dll-sys copied next to the executable."""
import json
import os
from pathlib import Path
import sys
import tarfile

root = Path(__file__).resolve().parents[4]
target = sys.argv[1]
release = root / 'apps/desktop/src-tauri/target' / ('debug' if target == 'debug' else Path(target) / 'release')
archive = json.loads((release / 'archive.json').read_text())['name']
sdk = Path(os.environ['CEF_PATH'])
archives = list(sdk.rglob(archive))
if len(archives) != 1:
    raise RuntimeError(f'expected one matching CEF archive under {sdk}')

# download-cef flattens Release and Resources, but discards the license.
license_file = release / 'LICENSE.txt'
with tarfile.open(archives[0], mode='r|bz2') as source:
    for member in source:
        if member.name == archive.removesuffix('.tar.bz2') + '/LICENSE.txt' and member.isfile():
            license_file.write_bytes(source.extractfile(member).read())
            break
    else:
        raise RuntimeError('missing license in CEF archive')

names = ['LICENSE.txt', 'CREDITS.html', 'libcef.so', 'resources.pak', 'icudtl.dat',
         'chrome_100_percent.pak', 'chrome_200_percent.pak', 'v8_context_snapshot.bin',
         'carbon-helper']
for optional in ('libEGL.so', 'libGLESv2.so', 'libvk_swiftshader.so', 'libvulkan.so.1',
                 'vk_swiftshader_icd.json', 'snapshot_blob.bin'):
    if (release / optional).is_file():
        names.append(optional)
locales = list((release / 'locales').glob('*.pak'))
if not locales:
    raise RuntimeError('CEF locales missing')
paths = [release / name for name in names] + locales
files = {'/usr/lib/carbon/cef/' + str(p.relative_to(release)): str(p.resolve(strict=True)) for p in paths}
config = {'bundle': {'linux': {kind: {'files': files} for kind in ('appimage', 'deb', 'rpm')}}}
(release / 'cef-package.conf.json').write_text(json.dumps(config, indent=2) + '\n')
