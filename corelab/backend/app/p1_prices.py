"""City-specific prices from P1 catalogue snapshots."""
from decimal import Decimal, ROUND_CEILING

P1_CITY_CODES = {"710000000": "Астана", "750000000": "Алматы", "551010000": "Павлодар"}


def p1_city_prices(raw):
    prices = {}
    regional = raw.get("overCityPrices")
    if isinstance(regional, list):
        for row in regional:
            if not isinstance(row, dict) or not isinstance(row.get("city"), str):
                continue
            city = row["city"].strip()
            if not city:
                continue
            price = row.get("price")
            bonus = row.get("bonusPrice", row.get("priceBonus"))
            amounts = {}
            if type(price) in (int, float) and 0 < price <= 2**53 - 1:
                amounts["price"] = price
            if type(bonus) in (int, float) and 0 < bonus <= (2**53 - 1) / 100:
                amounts["priceBonus"] = bonus
            if amounts:
                prices[city] = amounts

    # The aggregate contains currently applicable fixed prices by city.
    fixed = raw.get("cityPrices")
    if isinstance(fixed, dict):
        for code, price in fixed.items():
            city = P1_CITY_CODES.get(code)
            if city and type(price) in (int, float) and 0 < price <= 2**53 - 1:
                prices.setdefault(city, {})["price"] = price
    return prices


def rounded_installment_price(price):
    return int((Decimal(str(price)) / 5).to_integral_value(rounding=ROUND_CEILING) * 5)


def p1_city_loan_prices(raw):
    return {city: rounded_installment_price(amounts["price"])
            for city, amounts in p1_city_prices(raw).items() if "price" in amounts}
