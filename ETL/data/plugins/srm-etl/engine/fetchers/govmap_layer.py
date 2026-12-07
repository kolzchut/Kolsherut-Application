import pandas as pd
import requests

from conf import settings

DEFAULT_TIMEOUT_SECONDS = 120
# GovMap returns at most this many features per call, so a full answer means more may exist
MAX_FEATURES_PER_CALL = 500
MAX_SPLIT_DEPTH = 8
# Israel in the Israeli grid (EPSG:2039): x_min, y_min, x_max, y_max
ISRAEL_BBOX = (100000, 350000, 300000, 800000)


def bbox_polygon(x_min, y_min, x_max, y_max):
    return (f'POLYGON(({x_min} {y_min}, {x_max} {y_min}, {x_max} {y_max}, '
            f'{x_min} {y_max}, {x_min} {y_min}))')


def split_bbox(x_min, y_min, x_max, y_max):
    x_mid, y_mid = (x_min + x_max) / 2, (y_min + y_max) / 2
    return [(x_min, y_min, x_mid, y_mid), (x_mid, y_min, x_max, y_mid),
            (x_min, y_mid, x_mid, y_max), (x_mid, y_mid, x_max, y_max)]


def query_layer_features(url, layer_name, field_names, bbox):
    response = requests.post(
        url,
        json={
            'data': {'geometry': bbox_polygon(*bbox), 'radius': 0,
                     'layers': [{'name': layer_name, 'fields': field_names}]},
            'apiToken': settings.GOVMAP_API_KEY,
        },
        headers={'Origin': settings.GOVMAP_REQUEST_ORIGIN, 'Referer': settings.GOVMAP_REQUEST_ORIGIN + '/'},
        timeout=DEFAULT_TIMEOUT_SECONDS,
    )
    response.raise_for_status()
    payload = response.json()
    # GovMap can answer 200 with an error body; treat a reply without the layer as a failure
    if layer_name not in (payload.get('layers') or {}):
        raise ValueError(f'GovMap returned no "{layer_name}" layer: {str(payload)[:300]}')
    return payload['layers'][layer_name]


def collect_layer_features(url, layer_name, field_names, bbox, depth=0):
    features = query_layer_features(url, layer_name, field_names, bbox)
    if len(features) < MAX_FEATURES_PER_CALL:
        return {feature['id']: feature['attributes'] for feature in features}
    if depth >= MAX_SPLIT_DEPTH:
        raise ValueError(f'GovMap layer "{layer_name}" still returns {len(features)} features '
                         f'after {depth} splits of the area')
    collected = {}
    for quarter in split_bbox(*bbox):
        collected.update(collect_layer_features(url, layer_name, field_names, quarter, depth + 1))
    return collected


def fetch_govmap_layer(url, params, api_spec):
    """Fetch every feature of a GovMap layer through its spatial-analysis API.

    The `fields` map in the spec names the layer fields to request and the column
    each one becomes. Areas that hit GovMap's per-call cap are split into quarters
    until every feature is returned; features on a split line are kept once.
    """
    field_map = api_spec['fields']
    features = collect_layer_features(url, api_spec['layer'], list(field_map), ISRAEL_BBOX)
    # An empty load would mark every existing row of this source inactive
    if not features:
        raise ValueError(f'GovMap layer "{api_spec["layer"]}" returned no features')
    frame = pd.DataFrame(list(features.values()), columns=list(field_map)).rename(columns=field_map)
    return {'frame': frame, 'payload': None}
