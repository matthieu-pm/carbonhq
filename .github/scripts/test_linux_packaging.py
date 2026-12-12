import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest


class LinuxPackagingTest(unittest.TestCase):
    def test_release_without_copied_cef_metadata(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            script = Path("apps/desktop/scripts/linux-packaging/stage-cef.py")
            (root / script.parent).mkdir(parents=True)
            shutil.copyfile(Path(__file__).resolve().parents[2] / script, root / script)
            target = root / "apps/desktop/src-tauri/target"
            sdk = target / "cef-sdk/154.0.34"
            for arch in ("x86_64", "aarch64"):
                runtime = sdk / f"cef_linux_{arch}"
                (runtime / "locales").mkdir(parents=True)
                for name in ("CREDITS.html", "libcef.so", "resources.pak", "icudtl.dat",
                             "chrome_100_percent.pak", "chrome_200_percent.pak",
                             "v8_context_snapshot.bin", "locales/en-US.pak"):
                    (runtime / name).write_text(arch)
                archive = f"cef-{arch}.tar.bz2"
                (runtime / "archive.json").write_text(json.dumps({"name": archive}))
                with tarfile.open(sdk / archive, "w:bz2") as source:
                    source.add(runtime / "CREDITS.html", arcname=f"cef-{arch}/LICENSE.txt")

            for arch in ("x86_64", "aarch64"):
                triple = f"{arch}-unknown-linux-gnu"
                release = target / triple / "release"
                release.mkdir(parents=True)
                (release / "carbon-helper").write_text(arch)
                subprocess.run([sys.executable, root / script, triple], check=True,
                               env=dict(os.environ, CEF_PATH=str(sdk.parent)))
                self.assertEqual((release / "libcef.so").read_text(), arch)
                config = json.loads((release / "cef-package.conf.json").read_text())
                for kind in ("deb", "rpm", "appimage"):
                    files = config["bundle"]["linux"][kind]["files"]
                    locales = Path(files["/usr/lib/carbon/cef/locales"])
                    self.assertEqual((locales / "en-US.pak").read_text(), arch)
                    for name in ("LICENSE.txt", "carbon-helper", "libcef.so"):
                        self.assertEqual(Path(files[f"/usr/lib/carbon/cef/{name}"]).read_text(), arch)
