"""Public search metadata for the static library."""
import csv
import json
import re
from pathlib import PurePosixPath
from urllib.parse import quote

from library_catalog import CSCA, ROOT, audio_set, public_url, published


def readings():
    # Supplement the HSK word list with characters in book and film titles.
    extra = """
    丝si 主zhu 丽li 习xi 亚ya 京jing 今jin 仙xian 俑yong 兽shou 农nong 凤feng 刘liu 功gong
    医yi 午wu 博bo 即ji 历li 及ji 唐tang 喜xi 器qi 坛tan 堰yan 壁bi 夕xi 夫fu 奇qi 妮ni 娘niang
    娜na 婚hun 孙sun 尹yin 尼ni 履lv 屹yi 峡xia 工gong 己ji 师shi 庆qing 庸yong 影ying 恐kong 意yi
    拳quan 故gu 敦dun 文wen 斌bin 旗qi 明ming 星xing 机ji 李li 林lin 果guo 标biao 案an 森sen
    概gai 民min 汉han 泰tai 灸jiu 烤kao 煌huang 物wu 状zhuang 狮shi 现xian 珣xun 瓷ci 相xiang
    盾dun 矛mao 知zhi 程cheng 竹zhu 笼long 筝zheng 筷kuai 维wei 绸chou 缘yuan 耳er 胡hu 脑nao
    腐fu 芦lu 苏su 荣rong 莫mo 菊ju 菲fei 葫hu 虫chong 蜡la 袍pao 语yu 豆dou 贝bei 蹈dao 速su
    锦jin 阳yang 际ji 音yin 颜yan 饺jiao 魔mo 鸭ya 鹊que
    """
    vocab = {item[0]: item[1:] for item in extra.split()}
    with (ROOT / "data/translations_ru.csv").open(encoding="utf-8") as stream:
        for row in csv.DictReader(stream):
            vocab.setdefault(row["hanzi"], re.split("[,;]", row["pinyin"])[0])
    vocab.update({"还": "hai", "得": "de", "了": "le"})
    return vocab


def pinyin(text, vocab):
    # Longest word first, to prefer the contextual reading of polyphonic characters.
    text = re.sub(r"[.…]+", "", text)
    for phrase in re.findall(r"[一-鿿]+", text):
        result = []
        while phrase:
            size = min(8, len(phrase))
            while size > 1 and phrase[:size] not in vocab:
                size -= 1
            result.append(vocab.get(phrase[:size], " "))
            phrase = phrase[size:]
        yield "".join(result)


def search_index(records):
    vocab = readings()
    rows = []
    content = json.loads((ROOT / "content.json").read_text(encoding="utf-8"))
    sections = {"additional/" + e["slug"]: e for e in content["additional"] if e.get("searchTerms")}
    indexed = set()
    for material in published(records):
        if material.get("resource", {}).get("status", "ok") != "ok":
            continue
        row = {key: material[key] for key in
               ("title", "description", "author", "levels", "standards", "category")}
        terms = [material["subcategory"], *material["tags"]]
        if material["category"] == "journals":
            terms.extend(["我会自己读", "Disney Learning"])
        original = material.get("originalTitle")
        if original and original not in terms:
            terms.append(original)
        for placement in material["placements"]:
            key = placement["section"]
            if key.startswith("library/culture/") and material["subcategory"] == "books":
                row["category"] = "culture"
            if key in sections:
                entry = sections[key]
                if key == "additional/business-chinese":
                    row["category"] = "business"
                terms.extend(entry["searchTerms"])
                if key not in indexed:
                    rows.append(dict(title=" · ".join(filter(None, (entry["title"], entry.get("zh")))),
                                     description=entry["desc"], author=None, category=row["category"],
                                     levels=[], standards=[], terms=" ".join(entry["searchTerms"]),
                                     targets=[dict(format="section", url=key + ".html")]))
                    indexed.add(key)
            if material["category"] == "csca":
                terms.extend(CSCA["subjects"][material["subcategory"]])
                terms.append(CSCA["groups"][placement["section"].split("#")[1]])
            for key in ("title", "description"):
                if placement.get(key) and placement[key] != row[key]:
                    terms.append(placement[key])
        targets = []
        if material.get("url"):
            targets.append(dict(format="web", url=material["url"]))
        for file in material["files"]:
            name = PurePosixPath(file["path"]).name
            terms.append(name)
            target = dict(format=file["format"])
            if material["access"] == "private":
                target["ref"] = material["id"] + "/" + file["id"]
            else:
                target["url"] = public_url(file) or "../" + quote(file["path"])
            targets.append(target)
        if audio_set(material):
            for placement in material["placements"]:
                if placement["section"].startswith("hsk-"):
                    level = placement["section"].split("/")[0]
                    targets = [dict(format="mp3", url=f'{level}/index.html#material-{material["id"]}')]
                    break
        text = " ".join(filter(None, [row["title"], row["description"], row["author"], *terms]))
        row["terms"] = " ".join(dict.fromkeys([*terms, *pinyin(text, vocab)]))
        row["targets"] = targets
        rows.append(row)
    return rows
