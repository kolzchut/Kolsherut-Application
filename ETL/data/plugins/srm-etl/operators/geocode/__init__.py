import re
import requests
from collections import Counter

import dataflows as DF

from dataflows_airtable import dump_to_airtable, load_from_airtable
from dataflows_airtable.consts import AIRTABLE_ID_FIELD

from pyproj import Transformer
import geocoder

from conf import settings
from operators.publish.shared.location_accuracy import ACCURATE_TYPES
from srm_tools.logger import logger
from srm_tools.error_notifier import invoke_on


# GovMap names the layer of each result in its id ("address|ADDR|53583187");
# these are the layers we accept, under the accuracy names the rest of the ETL uses
GOVMAP_LAYER_ACCURACY = {
    'ADDR': 'ADDRESS',
    'POI_MID_POINT': 'POI_MID_POINT',
    'STREET_MID_POINT': 'STREET_MID_POINT',
    'LAYER_NEIGHBORHOODS_AREA': 'NEIGHBORHOODS_AREA',
    'SETL_MID_POINT': 'SETL_MID_POINT',
}
GOVMAP_POINT = re.compile(r'POINT\s*\(\s*([-\d.]+)\s+([-\d.]+)\s*\)')


def govmap_search(keyword):
    """Look up a keyword in GovMap's search service.

    Args:
        keyword: Free-text address or place name.

    Returns:
        A dict with accuracy, address, x and y (Israeli grid, EPSG:2039), or
        None when GovMap has no usable result or the call fails, so the caller
        falls back to Google.
    """
    try:
        resp = requests.post(
            settings.GOVMAP_SEARCH_API,
            json=dict(searchText=keyword, language='he', maxResults=1, isAccurate=True, apiKey=settings.GOVMAP_API_KEY),
            headers=dict(Origin=settings.GOVMAP_REQUEST_ORIGIN, Referer=settings.GOVMAP_REQUEST_ORIGIN + '/'),
            timeout=30,
        )
    except requests.RequestException as e:
        logger.error(f'GovMap search failed for {keyword!r}: {e}')
        return None
    if resp.status_code != 200:
        logger.error(f'GovMap search failed for {keyword!r}: {resp.status_code} {resp.text[:300]}')
        return None
    try:
        payload = resp.json()
    except ValueError:
        logger.error(f'GovMap search returned non-JSON for {keyword!r}: {resp.text[:300]}')
        return None
    if not isinstance(payload, dict) or payload.get('errors') or 'results' not in payload:
        # GovMap answers 200 with the reason under "errors" (see engine/fetchers/govmap_layer.py)
        logger.error(f'GovMap search failed for {keyword!r}: {str(payload)[:300]}')
        return None
    results = payload['results'] or []
    if not results:
        return None
    result = results[0]
    layer = (result.get('id') or '').split('|')[1:2]
    accuracy = GOVMAP_LAYER_ACCURACY.get(layer[0]) if layer else None
    point = GOVMAP_POINT.search(result.get('centroid') or result.get('shape') or '')
    if not point:
        logger.error(f'GovMap result without a point for {keyword!r}: {str(result)[:300]}')
        return None
    if not accuracy:
        return None
    return dict(accuracy=accuracy, address=result.get('text'), x=float(point.group(1)), y=float(point.group(2)))


def google_city(resp):
    return (
        resp.raw.get('locality', {}).get('long_name') or
        resp.raw.get('administrative_area_level_2', {}).get('long_name') or
        resp.city
    )


def geocode(stats):
    """Resolves each row with GovMap, then Google, counting the outcomes in stats.

    A row is marked NOT_FOUND only when Google answers ZERO_RESULTS. When Google
    refuses the request (a bad key, quota), the row is left without coordinates
    or city, so the next run tries it again.
    """
    transformer = Transformer.from_crs('EPSG:2039', 'EPSG:4326', always_xy=True)
    def func(row):
        keyword = row.get('alternate_address') or row.get('id')
        if not keyword:
            return
        pluscode = len(keyword) > 4 and keyword[4] == '+'
        row['status'] = 'VALID'
        row['resolved_lat'] = row['resolved_lon'] = None

        if keyword == 'שירות ארצי' or keyword == 'כל הארץ':
            row['accuracy'] = 'NATIONAL_SERVICE'
            row['provider'] = 'national'
            row['resolved_address'] = 'שירות ארצי'
            return

        found = None if pluscode else govmap_search(keyword)
        if found:
            row['accuracy'] = found['accuracy']
            row['provider'] = 'govmap'
            row['resolved_address'] = found['address']
            row['resolved_lon'], row['resolved_lat'] = transformer.transform(found['x'], found['y'])
            stats['govmap'] += 1

        if any(row.get(f) is None for f in ('resolved_lat', 'resolved_lon', 'resolved_address')) \
            or row.get('accuracy') not in ACCURATE_TYPES:
            print('ROW', row)
            resp = geocoder.google(keyword, language='he', key=settings.GOOGLE_MAPS_API_KEY)
            if resp.ok:
                accuracy = resp.accuracy
                address = resp.address
                if accuracy == 'GEOMETRIC_CENTER':
                    if resp.quality == 'establishment':
                        accuracy = 'POI_MID_POINT'
                    elif resp.quality == 'plus_code':
                        accuracy = 'ROOFTOP'
                    else:
                        print(accuracy, resp.quality)
                if pluscode:
                    accuracy = 'ADDR_V1'
                    address = row.get('id')
                row['accuracy'] = accuracy
                row['provider'] = 'google'
                row['resolved_address'] = address
                row['resolved_city'] = google_city(resp)
                row['resolved_lon'], row['resolved_lat'] = resp.lng, resp.lat
                stats['google'] += 1
            elif resp.status == 'ZERO_RESULTS':
                row['status'] = 'NOT_FOUND'
                stats['not_found'] += 1
            else:
                logger.error(f'Google geocoding failed for {keyword!r}: {resp.status}')
                stats['google_failed'] += 1

        if row.get('resolved_lat') and row.get('resolved_lon') and not row.get('resolved_city'):
            resp = geocoder.google('{}, {}'.format(row['resolved_lat'], row['resolved_lon']), language='he', key=settings.GOOGLE_MAPS_API_KEY)
            if resp.ok:
                row['resolved_city'] = google_city(resp)
            elif resp.status != 'ZERO_RESULTS':
                logger.error(f'Google reverse geocoding failed for {keyword!r}: {resp.status}')
                stats['city_failed'] += 1
            # "unknown" only when Google answered; after a refusal the city stays empty and is retried
            if not row.get('resolved_city') and resp.status in ('OK', 'ZERO_RESULTS'):
                row['resolved_city'] = 'unknown'

        if row.get('resolved_address'):
            if row['resolved_address'].endswith(', ישראל'):
                row['resolved_address'] = row['resolved_address'][:-7]
            row['resolved_address'] = row['resolved_address'].replace(' | ', ', ')
    return func

def runGeocoding(*_):
    print('GEOCODING')
    stats = Counter()
    DF.Flow(
        load_from_airtable(settings.AIRTABLE_STAGING_BASE, settings.AIRTABLE_LOCATION_TABLE, settings.AIRTABLE_VIEW, settings.AIRTABLE_API_KEY),
        DF.update_resource(-1, name='locations'),
        DF.filter_rows(lambda r: any((not r.get(f)) for f in ('resolved_lat', 'resolved_lon', 'resolved_city'))),
        DF.filter_rows(lambda r: r.get('status') not in ('NOT_FOUND', )),
        DF.select_fields([AIRTABLE_ID_FIELD, 'id', 'status', 'provider', 'alternate_address', 'accuracy', 'resolved_lat', 'resolved_lon', 'resolved_address', 'resolved_city']),
        DF.set_type('resolved_l.+', type='number', transform=lambda v: float(v) if v is not None else None),
        geocode(stats),
        dump_to_airtable({
            (settings.AIRTABLE_STAGING_BASE, settings.AIRTABLE_LOCATION_TABLE): {
                'resource-name': 'locations',
                'typecast': True
            }
        }, settings.AIRTABLE_API_KEY),
        DF.dump_to_path('geocode'),
    ).process()
    print('GEOCODE SUMMARY', dict(stats))

def operator(*_):
    invoke_on(runGeocoding, 'Geocode')

if __name__ == '__main__':
    operator()
