"""Import the approved, finished Editor icons. The deployment needs no Python."""

from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path

parser = ArgumentParser(description=__doc__)
parser.add_argument("pack", type=Path, help="Approved BrandIdentity apps/editor directory")
source = parser.parse_args().pack
root = Path(__file__).resolve().parent.parent
names = (
    "favicon.ico", "favicon-16x16.png", "favicon-32x32.png", "favicon-48x48.png",
    "apple-touch-icon.png", "icon-192.png", "icon-512.png", "icon-1024.png",
    "maskable-icon-192.png", "maskable-icon-512.png",
)

assets = {name: (source / name).read_bytes() for name in names}
if sha256(assets["icon-512.png"]).hexdigest() != "9853f8a4acffd21d74cc005cb79eca2a0a67dc0756712094ee4fcdddd2828057":
    parser.error("Expected the approved 512px Editor icon from the Genesis glass pack.")

for name, content in assets.items():
    (root / name).write_bytes(content)
print("Copied all 10 approved Editor icon assets.")
