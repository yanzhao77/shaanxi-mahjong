import pathlib
import sys

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

root = pathlib.Path(__file__).resolve().parent.parent
strings = "".join(
    file.read_text(encoding="utf-8")
    for directory, extension in (("client", "*.ts"), ("server", "*.ts"), ("shared", "*.ts"), ("preview", "*.html"))
    for file in (root / directory).rglob(extension)
)
options = subset.Options()
options.name_legacy = True
font = TTFont(sys.argv[1])
if "glyf" not in font:
    raise ValueError("Use the TrueType source font")
subsetter = subset.Subsetter(options=options)
output = root / "assets" / "font.ttf"
previous = TTFont(output).getBestCmap() if output.exists() else {}
subsetter.populate(text=strings, unicodes=set(previous) | set(range(32, 127)))
subsetter.subset(font)
if "fvar" in font:
    instantiateVariableFont(font, {"wght": 400}, inplace=True)
names = font["name"]
aliases = {
    1: "Mahjong Sans", 2: "Regular", 3: "MahjongSans-Regular",
    4: "Mahjong Sans Regular", 6: "MahjongSans-Regular",
    16: "Mahjong Sans", 17: "Regular", 18: "Mahjong Sans Regular",
}
for record in list(names.names):
    if name := aliases.get(record.nameID):
        names.setName(name, record.nameID, record.platformID, record.platEncID, record.langID)
font.save(output)
