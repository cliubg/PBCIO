import httpx

from app.data_providers.pbcio.cftc import CftcProvider, parse_cftc_legacy

SAMPLE = '''
GOLD - COMMODITY EXCHANGE INC.                                       Code-088691
FUTURES ONLY POSITIONS AS OF 12/16/26                         |
--------------------------------------------------------------| NONREPORTABLE
      NON-COMMERCIAL      |   COMMERCIAL    |      TOTAL      |   POSITIONS
--------------------------|-----------------|-----------------|-----------------
  LONG  | SHORT  |SPREADS |  LONG  | SHORT  |  LONG  | SHORT  |  LONG  | SHORT
--------------------------------------------------------------------------------
(CONTRACTS OF 100 TROY OUNCES)                       OPEN INTEREST:      365,321
COMMITMENTS
 217,323   48,766   55,748   50,879  241,254  323,950  345,768   41,371   19,553

CHANGES FROM 12/14/26 (CHANGE IN OPEN INTEREST:        501)
     522     -322     -608      967    1,949      881    1,019     -380     -518

SILVER - COMMODITY EXCHANGE INC.                                     Code-084691
FUTURES ONLY POSITIONS AS OF 12/16/26                         |
--------------------------------------------------------------| NONREPORTABLE
      NON-COMMERCIAL      |   COMMERCIAL    |      TOTAL      |   POSITIONS
--------------------------|-----------------|-----------------|-----------------
  LONG  | SHORT  |SPREADS |  LONG  | SHORT  |  LONG  | SHORT  |  LONG  | SHORT
--------------------------------------------------------------------------------
(CONTRACTS OF 5,000 TROY OUNCES)                     OPEN INTEREST:      112,728
COMMITMENTS
  33,868   20,341   23,819   32,035   55,985   89,722  100,145   23,006   12,583

CHANGES FROM 12/14/26 (CHANGE IN OPEN INTEREST:       -640)
      12     -530     -202     -421       44     -409     -688     -231       41
'''


def test_parse_cftc_gold_and_silver():
    gold = parse_cftc_legacy(SAMPLE, 'GOLD - COMMODITY EXCHANGE INC.')
    assert gold['date'] == '2026-12-16'
    assert gold['open_interest'] == 365321
    assert gold['value'] == 217323 - 48766
    assert gold['net_change'] == 522 - (-322)
    assert gold['open_interest_change'] == 501
    silver = parse_cftc_legacy(SAMPLE, 'SILVER - COMMODITY EXCHANGE INC.')
    assert silver['value'] == 33868 - 20341
    assert silver['net_change'] == 12 - (-530)
    assert parse_cftc_legacy(SAMPLE, 'NOT THERE') is None


def test_cftc_provider_fetches_symbol_row():
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=SAMPLE)

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        provider = CftcProvider({'min_interval': 0}, client=client)
        result = provider.fetch('series', {'symbol': 'CFTC_GOLD'})
    row = result.rows[0]
    assert row['symbol'] == 'CFTC_GOLD' and row['frequency'] == 'weekly'
    assert row['value'] == 168557 and row['noncomm_long'] == 217323
