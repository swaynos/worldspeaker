"""Canonicalize only Loom's locally generated Minecraft compile input."""
import hashlib
from pathlib import Path
import sys
import tempfile
import zipfile

jar = Path(sys.argv[1])
if hashlib.sha256(jar.read_bytes()).hexdigest() in {
    "cc6b975f28ea3fa736d5f61d7b8fd460110f53b804d6f5da0c1e7a6ebac0ce84",
    "5959b24edf56aae136239731b9f0cc1041b030305aeb18fa7406e79c927fab20",
    "e8ddbc3dd2962bca6ca0bbc8e2af514afb104928da4ae7434b732715e2f7eb0b",
}:
    sys.exit(0)
with zipfile.ZipFile(jar) as source, tempfile.NamedTemporaryFile(dir=jar.parent, delete=False) as temp:
    target = Path(temp.name)
    try:
        names = source.namelist()
        if len(names) != len(set(names)):
            raise ValueError('Duplicate Minecraft entries')
        with zipfile.ZipFile(temp, 'w', compression=zipfile.ZIP_STORED) as output:
            for name in sorted(names):
                info = zipfile.ZipInfo(name)
                info.create_system = 3
                info.external_attr = (0o40755 if name.endswith('/') else 0o100644) << 16
                output.writestr(info, source.read(name))
        temp.flush()
        digest = hashlib.sha256(target.read_bytes()).hexdigest()
        if digest != 'e8ddbc3dd2962bca6ca0bbc8e2af514afb104928da4ae7434b732715e2f7eb0b':
            raise ValueError('Unrecognized generated Minecraft content: ' + digest)
        target.replace(jar)
    finally:
        target.unlink(missing_ok=True)
