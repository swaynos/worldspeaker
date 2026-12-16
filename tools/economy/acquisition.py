"""Offline evidence only: acquisition.py SERVER_JAR SAVED_INPUT RANK_JSON > metadata.json.

RANK_JSON supplies remaining (registry IDs). Loot references describe vanilla
entries, not effective datapacks, availability, expected yields or permissions.
The sidecar is never a valuation input. Requires Python 3.9+.
"""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile


def digest(path):
    with path.open('rb') as stream:
        h = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1048576), b''):
            h.update(chunk)
        return h.hexdigest()


def references(entry, pointer):
    if entry.get('type') == 'minecraft:item':
        yield entry['name'], pointer
    for i, child in enumerate(entry.get('children', [])):
        yield from references(child, f'{pointer}/children/{i}')


def classify(recipe, definition):
    result = definition['result']
    primary = {'id': result['id'], 'count': str(result.get('count', 1))}
    if result.get('components') or primary not in recipe['outputs']:
        raise ValueError('Unmatched vanilla result: ' + recipe['id'])
    extra = list(recipe['outputs'])
    extra.remove(primary)
    containers = []
    # Only attribute a transformed container when the snapshot balances exactly.
    for filled, empty in [('minecraft:milk_bucket', 'minecraft:bucket'),
                          ('minecraft:honey_bottle', 'minecraft:glass_bottle')]:
        count = sum(int(x['count']) for x in recipe['inputs'] if x['id'] == filled)
        remainder = {'id': empty, 'count': str(count)}
        if count and remainder in extra:
            extra.remove(remainder)
            containers.append({'consumed': filled, **remainder})
    return {'inputs': recipe['inputs'], 'primary': primary, 'containerOutputs': containers,
            'otherOutputs': extra, 'unchangedReturns': recipe['returned'],
            'requiresOriginal': any(x['id'] == primary['id'] for x in recipe['inputs'])}


def collect(jar, bundle, selection):
    snapshot = json.loads(bundle.read_bytes())['input']['snapshot']
    targets = json.loads(selection.read_bytes())['remaining']
    ids = set(targets)
    if not ids or len(ids) != len(targets) or not ids <= {x['id'] for x in snapshot['items']}:
        raise ValueError('Invalid or duplicate target')
    items = {key: {'references': [], 'production': [], 'consumption': []} for key in sorted(ids)}
    tables, recipes = {}, {}
    with ZipFile(jar) as archive:
        if json.loads(archive.read('version.json'))['id'] != '26.3':
            raise ValueError('Expected Minecraft 26.3')
        for path in sorted(archive.namelist()):
            if not path.startswith('data/minecraft/loot_table/') or not path.endswith('.json'):
                continue
            table = json.loads(archive.read(path))
            for i, pool in enumerate(table.get('pools', [])):
                for j, entry in enumerate(pool['entries']):
                    for key, pointer in references(entry, f'/pools/{i}/entries/{j}'):
                        if key in ids:
                            tables[path] = table
                            items[key]['references'].append({'table': path, 'pointer': pointer})
        for recipe in sorted(snapshot['recipes'], key=lambda r: r['id']):
            produced = ids & {x['id'] for x in recipe['outputs']}
            consumed = ids & {x['id'] for x in recipe['inputs']}
            if not (produced or consumed):
                continue
            key = recipe['id']
            if key in recipes or not key.startswith('minecraft:'):
                raise ValueError('Unexpected recipe: ' + key)
            path = 'data/minecraft/recipe/' + key[10:].split('/worldspeaker_variant_')[0] + '.json'
            recipes[key] = {'path': path, **classify(recipe, json.loads(archive.read(path)))}
            for target in produced:
                items[target]['production'].append(key)
            for target in consumed:
                items[target]['consumption'].append(key)
    return {'schemaVersion': 1, 'scope': 'vanilla-direct-item-references-and-snapshot-conversions',
            'serverSha256': digest(jar), 'bundleSha256': digest(bundle),
            'items': items, 'recipes': recipes, 'lootTables': tables}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('jar', 'bundle', 'selection'):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    print(json.dumps(collect(args.jar, args.bundle, args.selection), sort_keys=True, separators=(',', ':')))
