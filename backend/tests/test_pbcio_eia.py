import httpx

from app.data_providers.pbcio.eia import EiaSpotProvider


def test_eia_keeps_negative_spot_prices_and_does_not_fill_nonrelease_dates():
    page = '''<html><title>Cushing, OK WTI Spot Price FOB (Dollars per Barrel)</title>
    <table><tr><th>Week Of</th><th>Mon</th><th>Tue</th><th>Wed</th><th>Thu</th><th>Fri</th></tr>
    <tr><td>2020 Apr-20 to Apr-24</td><td>-37.63</td><td>8.14</td><td></td><td>16.50</td><td>17.00</td></tr>
    <tr><td>2008 Dec-29 to Jan- 2</td><td></td><td></td><td>44.61</td><td></td><td>46.17</td></tr>
    </table></html>'''
    with httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(200, text=page))) as client:
        provider = EiaSpotProvider({'min_interval': 0}, client=client)
        result = provider.fetch('series', {'symbol': 'DCOILWTICO', 'start_date': '2008-12-29', 'end_date': '2020-04-23'})
    assert [(row['date'], row['value']) for row in result.rows] == [
        ('2008-12-31', 44.61), ('2009-01-02', 46.17),
        ('2020-04-20', -37.63), ('2020-04-21', 8.14), ('2020-04-23', 16.50),
    ]
    assert all(row['unit']=='USD/barrel' and row['price_basis']=='spot' for row in result.rows)


def test_eia_weekly_crude_stocks_from_api_v2():
    payload = {'response': {'data': [
        {'period': '2026-12-11', 'value': '422481'},
        {'period': '2026-12-04', 'value': 424555},
        {'period': '2026-11-27', 'value': None},
        {'period': 'invalid', 'value': 1},
    ]}}
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen['url'] = str(request.url)
        return httpx.Response(200, json=payload)

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        provider = EiaSpotProvider({'min_interval': 0, 'api_key': 'k'}, client=client)
        result = provider.fetch('series', {'symbol': 'WCESTUS1', 'end_date': '2026-12-15'})
    assert [(row['date'], row['value']) for row in result.rows] == [
        ('2026-12-04', 424555.0), ('2026-12-11', 422481.0),
    ]
    assert all(row['unit'] == '千桶' and row['frequency'] == 'weekly' and row['symbol'] == 'WCESTUS1' for row in result.rows)
    assert 'facets%5Bseries%5D%5B%5D=WCESTUS1' in seen['url'] or 'facets[series][]=WCESTUS1' in seen['url']
    assert 'api_key=k' in seen['url']


def test_eia_weekly_stocks_requires_key():
    provider = EiaSpotProvider({'min_interval': 0})
    try:
        provider.fetch('series', {'symbol': 'WCESTUS1'})
    except Exception as exc:  # SourceError
        assert 'EIA API Key' in str(exc)
    else:
        raise AssertionError('缺少 EIA API Key 时应报错')


def test_eia_weekly_production_and_refinery_use_their_own_endpoints():
    cases = [
        ('WCRFPUS2', 'petroleum/sum/sndw/data/', '14202', '千桶/日'),
        ('WPULEUS3', 'petroleum/pnp/wiup/data/', '96.9', '%'),
        ('WCRRIUS2', 'petroleum/pnp/wiup/data/', '17170', '千桶/日'),
        ('WGFUPUS2', 'petroleum/sum/sndw/data/', '8457', '千桶/日'),
        ('WKJUPUS2', 'petroleum/sum/sndw/data/', '1575', '千桶/日'),
    ]
    for symbol, endpoint, raw, unit in cases:
        seen = {}

        def handler(request: httpx.Request) -> httpx.Response:
            seen['url'] = str(request.url)
            return httpx.Response(200, json={'response': {'data': [{'period': '2026-12-11', 'value': raw}]}})

        with httpx.Client(transport=httpx.MockTransport(handler)) as client:
            provider = EiaSpotProvider({'min_interval': 0, 'api_key': 'k'}, client=client)
            result = provider.fetch('series', {'symbol': symbol})
        assert endpoint in seen['url']
        assert 'frequency=weekly' in seen['url']
        assert result.rows[0]['value'] == float(raw)
        assert result.rows[0]['unit'] == unit
        assert result.rows[0]['frequency'] == 'weekly'

