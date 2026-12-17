import re, sys, json

MONTHS = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec"
NAME = re.compile(
    r"^(?P<target_group>TG-)?V-Campaign"
    r"_(?P<type>[A-Za-z]+)"
    r"_(?P<product>[A-Z]+)(?P<year>\d{2})(?P<month>" + MONTHS + r")"
    r"(?:(?P<term>\d+[my])(?P<price>\d+(?:\.\d+)?)?)?"
    r"_(?P<event>[A-Z]{2,})"
    r"(?:_(?P<partner>Revolut))?"
    r"(?:_(?P<send>Reminder2|Reminder))?"
    r"_(?P<lt>LT)"
    r"(?:_(?P<role>ENTRY))?"
    r"(?:_(?P<channel>CC|Push_IAM|IAM))?$"
)

def parse(name):
    m = NAME.match(name)
    if not m:
        return None
    g = m.groupdict()
    return {
        "target_group": bool(g["target_group"]),
        "type": g["type"], "product": g["product"],
        "year": 2000 + int(g["year"]), "month": g["month"],
        "audience": g["term"], "price": g["price"],
        "event": g["event"], "partner": g["partner"],
        "send": {"Reminder": "reminder_1", "Reminder2": "reminder_2"}.get(g["send"], "main" if g["price"] else None),
        "role": "entry" if g["role"] else ("segment_or_canvas" if not g["term"] or not g["price"] else "step"),
        "channel": {"CC": "content_card", "Push_IAM": "push+in_app", "IAM": "in_app"}.get(g["channel"], "email" if g["term"] and g["price"] else None),
    }

if __name__ == "__main__":
    names = [l.strip() for l in open(sys.argv[1]) if l.strip()]
    bad = [n for n in names if parse(n) is None]
    for n in names:
        print(json.dumps({"name": n, **(parse(n) or {"error": "no match"})}))
    print(f"# parsed {len(names)-len(bad)}/{len(names)}", file=sys.stderr)
