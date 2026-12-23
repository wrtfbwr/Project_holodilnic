import json
import os
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from decimal import Decimal
from http.cookiejar import CookieJar
from time import monotonic, sleep
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener
from uuid import uuid4


class Client:
    def __init__(self):
        self.base_url = os.environ["FOODSTOCK_TEST_URL"].rstrip("/")
        self.origin = os.environ.get("APP_ORIGIN", self.base_url)
        self.opener = build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar()))

    def request(self, method, path, body=None, *, origin=None):
        headers = {"Origin": origin or self.origin}
        data = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body).encode()
        request = Request(self.base_url + path, data=data, headers=headers, method=method)
        try:
            response = self.opener.open(request, timeout=10)
        except HTTPError as error:
            response = error
        with response:
            payload = response.read()
            return response.status, json.loads(payload) if payload else None


class FoodStockApiTests(unittest.TestCase):
    def setUp(self):
        self.client = Client()

    def call(self, method, path, status=200, body=None, *, client=None, origin=None):
        actual, result = (client or self.client).request(method, path, body, origin=origin)
        self.assertEqual(actual, status, (method, path, result))
        return result

    def register(self, *, client=None):
        credentials = {"login": f"test_{uuid4().hex}", "password": uuid4().hex}
        profile = self.call(
            "POST", "/auth/register", 201, credentials | {"display_name": "API test"},
            client=client,
        )
        return credentials, profile

    def signed_in(self, *, client=None):
        credentials, profile = self.register(client=client)
        self.assertEqual(
            self.call("POST", "/auth/login", body=credentials, client=client), profile
        )
        return profile

    def new_product(self, unit="г", name=None):
        category = self.call("GET", "/categories")[0]
        body = {"name": name or f"API test {uuid4().hex}", "category_id": category["id"], "unit": unit}
        return self.call("POST", "/products", 201, body)

    def moscow_date(self):
        return date.fromisoformat(self.call("GET", "/fridge")["as_of_date"])

    def batches(self, product_id):
        result = []
        offset = 0
        while True:
            page = self.call("GET", f"/fridge?limit=100&offset={offset}")
            result.extend(row for row in page["items"] if row["product_id"] == product_id)
            offset += len(page["items"])
            if not page["items"] or offset >= page["total"]:
                return result

    def purchase(self, product, *positions):
        return self.call("POST", "/entries", 201, {
            "kind": "purchase",
            "items": [{"product_id": product["id"], **position} for position in positions],
        })

    def new_recipe(self, product, qty="10"):
        return self.call("POST", "/recipes", 201, {
            "name": f"API recipe {uuid4().hex}",
            "category": "breakfast",
            "base_portions": 1,
            "instructions": "Смешать ингредиенты.",
            "ingredients": [{"product_id": product["id"], "qty": qty}],
        })

    def write_off(self, batch_id, reason_id, qty):
        batch = self.call("GET", f"/batches/{batch_id}")
        return self.call("POST", "/write-offs", 201, {
            "reason_id": reason_id,
            "items": [{
                "batch_id": batch_id, "qty": qty, "expected_remaining": batch["remaining_qty"],
                "expected_product_id": batch["product_id"],
            }],
        })

    def test_authentication_and_origin(self):
        self.assertEqual(self.call("GET", "/health"), {"status": "ok"})
        self.call("GET", "/auth/me", 401)
        credentials, profile = self.register()
        self.call("POST", "/auth/register", 409, credentials | {"display_name": "Duplicate"})
        self.call("POST", "/auth/login", 401, credentials | {"password": uuid4().hex})
        self.call("POST", "/auth/login", 403, credentials, origin="https://example.invalid")

        self.assertEqual(self.call("POST", "/auth/login", body=credentials), profile)
        self.assertEqual(self.call("GET", "/auth/me"), profile)
        self.assertIsNone(self.call("POST", "/auth/logout", 204))
        self.call("GET", "/auth/me", 401)

    def test_registration_validation_and_login_limit(self):
        account = {
            "login": f"test_{uuid4().hex}",
            "password": uuid4().hex,
            "display_name": "API test",
        }
        for field in ("login", "display_name"):
            for value in ("\t", " \r\n ", "\u00a0", "\x00"):
                result = self.call("POST", "/auth/register", 422, account | {field: value})
                self.assertIn(field, result["fields"])

        credentials, _ = self.register()
        for _ in range(5):
            self.call("POST", "/auth/login", 401, credentials | {"password": uuid4().hex})
        result = self.call("POST", "/auth/login", 429, credentials)
        self.assertEqual(result["code"], "too_many_login_attempts")
        self.signed_in()

    def test_batch_correction_and_deletion(self):
        self.signed_in()
        product = self.new_product()
        expiry = str(self.moscow_date() + timedelta(days=2))
        purchase = self.purchase(
            product,
            {"qty": "100", "total_cost": "20.25", "expires_on": expiry},
            {"qty": "50", "total_cost": "5.00", "expires_on": None},
        )
        batches = {batch["remaining_qty"]: batch for batch in self.batches(product["id"])}
        first = f"/batches/{batches['100']['batch_id']}"
        sibling = f"/batches/{batches['50']['batch_id']}"
        original = self.call("GET", first)
        self.assertEqual(original["entry_id"], purchase["entry_id"])
        self.assertTrue(original["can_delete"])
        reasons = self.call("GET", "/write-off-reasons")
        eating = next(reason["id"] for reason in reasons if not reason["is_loss"])
        operation = self.write_off(original["batch_id"], eating, "20")["write_off_id"]

        correction = {
            "product_id": product["id"], "initial_qty": "120",
            "total_cost": "36.00", "expires_on": expiry,
        }
        self.call("PUT", first, 409, correction | {"initial_qty": "19"})
        corrected = self.call("PUT", first, body=correction)
        self.assertEqual((corrected["initial_qty"], corrected["remaining_qty"]), ("120", "100"))
        self.assertFalse(corrected["can_delete"])

        other = Client()
        self.signed_in(client=other)
        self.assertFalse(self.call("GET", first, client=other)["can_edit"])
        self.call("PUT", first, 403, correction, client=other)
        self.call("DELETE", sibling, 403, client=other)
        self.call("DELETE", first, 409)
        self.call("DELETE", sibling, 204)
        self.call("GET", sibling, 404)
        self.assertEqual(self.call("GET", first)["remaining_qty"], "100")
        self.call("POST", f"/write-offs/{operation}/cancel", 204)
        self.assertEqual(self.call("GET", first)["remaining_qty"], "120")
        self.call("DELETE", first, 204)
        self.assertEqual(self.batches(product["id"]), [])

    def test_entry_history_and_fridge_filters(self):
        user = self.signed_in()
        product = self.new_product()
        other_product = self.new_product()
        today = self.moscow_date()
        expiry = str(today + timedelta(days=2))
        entry = self.call("POST", "/entries", 201, {
            "kind": "purchase",
            "items": [
                {"product_id": product["id"], "qty": "100", "total_cost": "20.25", "expires_on": expiry},
                {"product_id": product["id"], "qty": "50", "total_cost": "5.00", "expires_on": None},
                {"product_id": other_product["id"], "qty": "10", "total_cost": "2.00", "expires_on": expiry},
            ],
        })
        next_entry = self.purchase(
            other_product, {"qty": "5", "total_cost": "1.00", "expires_on": expiry}
        )
        entries = f"/entries?user_id={user['id']}"
        self.assertEqual(
            [row["entry_id"] for row in self.call("GET", entries + "&order=asc")["items"]],
            [entry["entry_id"], next_entry["entry_id"]],
        )
        self.assertEqual(
            self.call("GET", entries + "&limit=1")["items"][0]["entry_id"], next_entry["entry_id"]
        )
        query = urlencode({
            "user_id": user["id"], "kind": "purchase", "product_id": product["id"],
            "date_from": today, "date_to": today + timedelta(days=1),
        })
        history = "/entries?" + query
        page = self.call("GET", history)
        self.assertEqual(page["total"], 1)
        receipt = page["items"][0]
        self.assertEqual(receipt["entry_id"], entry["entry_id"])
        self.assertEqual(receipt["total_cost"], "27.25")
        self.assertEqual(len(receipt["items"]), 3)
        self.assertTrue(all(batch["can_edit"] and batch["can_delete"] for batch in receipt["items"]))
        self.assertEqual(self.call("GET", history + "&offset=1")["items"], [])
        self.assertEqual(self.call("GET", history + "&offset=1")["total"], 1)
        self.assertEqual(self.call("GET", f"/entries?user_id={user['id']}&kind=initial")["total"], 0)
        other = Client()
        self.signed_in(client=other)
        other_receipt = self.call("GET", history, client=other)["items"][0]
        self.assertFalse(any(batch["can_edit"] for batch in other_receipt["items"]))

        filters = urlencode({
            "product_id": product["id"], "q": product["name"].upper(),
            "category_id": product["category_id"],
        })
        fridge = "/fridge?" + filters
        products = "/fridge/products?" + filters
        self.assertEqual(self.call("GET", fridge)["total"], 2)
        unknown = self.call("GET", fridge + "&expiry_status=unknown")["items"]
        self.assertEqual([batch["remaining_qty"] for batch in unknown], ["50"])
        self.assertEqual(self.call("GET", fridge + "&expires_by=" + expiry)["total"], 1)
        summary = self.call("GET", products)["items"][0]
        self.assertEqual(
            (summary["remaining_qty"], summary["valid_qty"], summary["expired_qty"],
             summary["unknown_qty"], summary["batch_count"]),
            ("150", "100", "0", "50", 2),
        )
        unknown_stock = self.call("GET", products + "&expiry_status=unknown")["items"][0]
        self.assertEqual(unknown_stock["remaining_qty"], "50")
        self.assertEqual(self.call("GET", products + "&offset=1")["total"], 1)

        self.call("DELETE", f"/batches/{unknown[0]['batch_id']}", 204)
        self.assertEqual(self.call("GET", products)["items"][0]["remaining_qty"], "100")
        corrected = self.call("GET", history)["items"][0]
        self.assertEqual((len(corrected["items"]), corrected["total_cost"]), (2, "22.25"))
        self.call("GET", fridge + "&expiry_status=invalid", 422)
        self.call("GET", f"/entries?date_from={today}&date_to={today}", 422)
        self.call("GET", "/fridge?expires_by=123", 422)

    def test_fridge_product_sorting(self):
        self.signed_in()
        today = self.moscow_date()
        prefix = f"Sort {uuid4().hex} "
        by_expiry = []
        for suffix, days in [("B", 1), ("A", 3), ("C", None)]:
            product = self.new_product(name=prefix + suffix)
            expiry = str(today + timedelta(days=days)) if days is not None else None
            self.purchase(product, {"qty": "10", "total_cost": "5", "expires_on": expiry})
            by_expiry.append(product["id"])
        path = "/fridge/products?" + urlencode({"q": prefix})
        for parameters, expected in [
            ("sort=expiry", by_expiry),
            ("sort=expiry&order=desc", [by_expiry[1], by_expiry[0], by_expiry[2]]),
            ("sort=name", [by_expiry[1], by_expiry[0], by_expiry[2]]),
        ]:
            page = self.call("GET", f"{path}&{parameters}")
            self.assertEqual([row["product_id"] for row in page["items"]], expected)
        self.call("GET", path + "&order=invalid", 422)

    def test_write_off_rejects_batch_with_changed_product(self):
        user = self.signed_in()
        original = self.new_product()
        replacement = self.new_product()
        expiry = str(self.moscow_date() + timedelta(days=2))
        self.purchase(original, {"qty": "100", "total_cost": "50", "expires_on": expiry})
        batch_id = self.batches(original["id"])[0]["batch_id"]
        batch_path = f"/batches/{batch_id}"
        reasons = self.call("GET", "/write-off-reasons")
        reason = next(reason["id"] for reason in reasons if not reason["is_loss"])
        item = {"batch_id": batch_id, "qty": "10", "expected_remaining": "100"}
        self.call("POST", "/write-offs", 422, {"reason_id": reason, "items": [item]})

        self.call("PUT", batch_path, body={
            "product_id": replacement["id"], "initial_qty": "100",
            "total_cost": "50", "expires_on": expiry,
        })
        stale = item | {"expected_product_id": original["id"]}
        result = self.call("POST", "/write-offs", 409, {"reason_id": reason, "items": [stale]})
        self.assertEqual(result["code"], "write_off_conflict")
        self.assertEqual(self.call("GET", batch_path)["remaining_qty"], "100")
        self.assertEqual(self.call("GET", f"/write-offs?user_id={user['id']}")["total"], 0)
        self.write_off(batch_id, reason, "10")
        self.assertEqual(self.call("GET", batch_path)["remaining_qty"], "90")

    def test_recipe_cooking_conflict_and_archive(self):
        self.signed_in()
        product = self.new_product()
        recipe = self.new_recipe(product, "10.125")
        path = f"/recipes/{recipe['id']}"
        missing = self.call("GET", path + "/preview")
        self.assertEqual(missing["ingredients"][0]["missing_qty"], "10.125")
        self.assertIsNone(missing["estimated_total_cost"])
        line = {"product_id": product["id"], "qty": "1"}
        self.call("PATCH", path, 422, {"name": "Invalid update", "ingredients": [line, line]})
        self.assertEqual(self.call("GET", path), recipe)
        updated = self.call("PATCH", path, body={"instructions": None})
        self.assertIsNone(updated["instructions"])
        self.assertEqual(updated["ingredients"], recipe["ingredients"])

        self.purchase(product, {"qty": "20", "total_cost": "2.00", "expires_on": None})
        preview = self.call("GET", path + "/preview")
        suggestion_query = urlencode({"q": recipe["name"]})
        suggestions = self.call("GET", "/recipes/suggestions?" + suggestion_query)["items"]
        self.assertEqual(preview["status"], "needs_confirmation")
        self.assertEqual(preview["estimated_total_cost"], "1.01")
        self.assertEqual(preview["estimated_per_portion"], "1.01")
        self.assertEqual(suggestions[0]["status"], preview["status"])
        batches = preview["ingredients"][0]["batches"]
        cooking = {"recipe_id": recipe["id"], "servings": 1, "items": batches}
        self.call("POST", "/cookings", 422, cooking)
        self.assertEqual(self.batches(product["id"])[0]["remaining_qty"], "20")
        cooking["items"] = [batch | {"confirm_unknown": True} for batch in batches]

        other = Client()
        self.signed_in(client=other)
        self.call("DELETE", path, 403, client=other)
        clients = (self.client, other)
        with ThreadPoolExecutor(max_workers=2) as workers:
            replies = list(workers.map(lambda cl: cl.request("POST", "/cookings", cooking), clients))
        self.assertCountEqual([status for status, _ in replies], [201, 409])
        winner = next(i for i, (status, _) in enumerate(replies) if status == 201)
        event = replies[winner][1]
        event_id = event["cooking_id"]
        self.assertEqual(
            (event["total_cost"], event["per_portion"], event["unknown_lines"]), ("1.01", "1.01", 0)
        )
        active = self.call("GET", f"/cookings?recipe_id={recipe['id']}&cancelled=false")["items"][0]
        self.assertEqual(active["known_cost"], "1.01")
        self.assertEqual(self.batches(product["id"])[0]["remaining_qty"], "9.875")

        self.call("DELETE", path, 204)
        self.call("GET", path, 404)
        self.call("GET", path + "/preview", 404)
        self.assertEqual(self.call("GET", "/recipes/suggestions?" + suggestion_query)["items"], [])
        cooked = self.call("GET", "/cookings/recipes?" + suggestion_query)
        self.assertEqual(cooked["items"], [{"id": recipe["id"], "name": recipe["name"]}])
        cancel = f"/cookings/{event_id}/cancel"
        self.call("POST", cancel, 403, client=clients[1 - winner])
        self.call("POST", cancel, 204, client=clients[winner])
        self.call("POST", cancel, 409, client=clients[winner])
        self.assertEqual(self.batches(product["id"])[0]["remaining_qty"], "20")
        history = self.call("GET", f"/cookings?recipe_id={recipe['id']}&cancelled=true")["items"][0]
        self.assertEqual((history["cooking_id"], history["recipe_id"]), (event_id, recipe["id"]))
        self.assertTrue(history["cancelled_at"])
        self.assertIsNone(history["total_cost"])
        self.assertEqual(self.call("GET", f"/cookings?recipe_id={recipe['id']}&cancelled=false")["total"], 0)

    def test_spending_consumption_and_losses(self):
        user = self.signed_in()
        product = self.new_product()
        today = self.moscow_date()
        self.purchase(product, {
            "qty": "100", "total_cost": "20.25",
            "expires_on": str(today + timedelta(days=2)),
        })
        batch_id = self.batches(product["id"])[0]["batch_id"]
        recipe = self.new_recipe(product, "25")
        preview = self.call("GET", f"/recipes/{recipe['id']}/preview?servings=2")
        plan = preview["ingredients"][0]["batches"]
        self.assertEqual(
            (preview["estimated_total_cost"], preview["estimated_per_portion"]), ("10.13", "5.07")
        )
        event = self.call("POST", "/cookings", 201, {"recipe_id": recipe["id"], "servings": 2, "items": plan})
        self.assertEqual((event["total_cost"], event["per_portion"]), ("10.13", "5.07"))
        reasons = self.call("GET", "/write-off-reasons")
        eating = next(reason["id"] for reason in reasons if not reason["is_loss"])
        spoilage = next(reason["id"] for reason in reasons if reason["name"] == "Продукт испортился")
        eaten = self.write_off(batch_id, eating, "5")
        lost = self.write_off(batch_id, spoilage, "10")
        self.assertEqual(eaten["total_cost"], "1.01")
        self.assertEqual(Decimal(eaten["loss"]), Decimal("0"))
        self.assertEqual(lost["loss"], "2.03")

        date_to = today + timedelta(days=2)
        period = {"date_from": today, "date_to": date_to, "user_id": user["id"]}
        spending = "/reports/spending?" + urlencode(period | {"category_id": product["category_id"]})
        product_query = urlencode(period | {"product_id": product["id"]})
        consumption = "/reports/consumption?" + product_query
        losses = "/reports/losses?" + product_query
        self.assertEqual(self.call("GET", spending)["total_spent"], "20.25")
        used = self.call("GET", consumption)["items"]
        self.assertEqual(sum(Decimal(row["used_qty"]) for row in used), Decimal("55"))
        ranking = "/reports/product-ranking?" + product_query
        ranked = self.call("GET", ranking)["items"][0]
        self.assertEqual((ranked["events"], ranked["used_qty"]), (2, "55"))
        self.assertEqual(self.call("GET", ranking + "&min_events=3")["total"], 0)
        write_off_history = "/write-offs?" + product_query + f"&reason_id={spoilage}"
        active = self.call("GET", write_off_history + "&cancelled=false")["items"][0]
        self.assertEqual(
            (active["write_off_id"], active["total_cost"], active["loss"]),
            (lost["write_off_id"], "2.03", "2.03"),
        )
        report = self.call("GET", losses)
        self.assertEqual(report["items"][0]["lost_qty"], "10")
        self.assertEqual(report["total_known_loss"], "2.03")
        self.assertEqual(report["total_unknown_lines"], 0)
        self.assertEqual(self.call("GET", losses + "&offset=10")["total_known_loss"], "2.03")
        self.call("POST", f"/write-offs/{lost['write_off_id']}/cancel", 204)
        self.assertEqual(self.call("GET", write_off_history + "&cancelled=false")["total"], 0)
        cancelled = self.call("GET", write_off_history + "&cancelled=true")["items"][0]
        self.assertIsNone(cancelled["loss"])
        self.assertEqual(self.call("GET", losses)["items"], [])
        self.assertEqual(self.call("GET", losses)["total_known_loss"], "0.00")
        self.assertEqual(self.call("GET", consumption)["items"], used)
        self.assertEqual(self.call("GET", spending)["total_spent"], "20.25")
        invalid_period = urlencode({"date_from": date_to, "date_to": today})
        self.assertIn("date_to", self.call("GET", "/reports/losses?" + invalid_period, 422)["fields"])
        self.call("POST", f"/cookings/{event['cooking_id']}/cancel", 204)
        self.assertEqual(self.call("GET", ranking)["items"][0]["events"], 1)

    def test_monthly_spending_refresh(self):
        user = self.signed_in()
        product = self.new_product()
        today = self.moscow_date()
        month = today.replace(day=1)
        next_month = (month + timedelta(days=32)).replace(day=1)
        query = urlencode({
            "date_from": month, "date_to": next_month, "user_id": user["id"],
            "category_id": product["category_id"],
        })
        path = "/reports/monthly-spending?" + query
        self.assertEqual(self.call("GET", path)["total_spent"], "0.00")
        self.purchase(product, {"qty": "100", "total_cost": "23.45", "expires_on": None})
        self.assertEqual(self.call("GET", "/reports/spending?" + query)["total_spent"], "23.45")

        deadline = monotonic() + 75
        report = self.call("GET", path)
        while report["total_spent"] != "23.45" and monotonic() < deadline:
            sleep(1)
            report = self.call("GET", path)
        self.assertEqual(report["total_spent"], "23.45")
        self.assertEqual(report["items"][0]["month"], str(month))
        self.assertEqual(self.call("GET", path + "&offset=1")["total"], 1)
        self.assertEqual(self.call("GET", path + "&offset=1")["total_spent"], "23.45")
        invalid = urlencode({"date_from": month + timedelta(days=1), "date_to": next_month})
        self.call("GET", "/reports/monthly-spending?" + invalid, 422)

    def test_loss_product_total_rounds_after_aggregation(self):
        self.signed_in()
        product = self.new_product()
        today = self.moscow_date()
        expiry = str(today + timedelta(days=2))
        reasons = self.call("GET", "/write-off-reasons")
        spoilage = next(reason["id"] for reason in reasons if reason["name"] == "Продукт испортился")

        for participant in range(2):
            if participant:
                self.signed_in()
            entry = self.purchase(product, {"qty": "100", "total_cost": "0.04", "expires_on": expiry})
            receipt = self.call("GET", f"/entries?product_id={product['id']}&limit=1")["items"][0]
            self.assertEqual(receipt["entry_id"], entry["entry_id"])
            self.write_off(receipt["items"][0]["batch_id"], spoilage, "10")
        query = urlencode({
            "date_from": today, "date_to": today + timedelta(days=1), "product_id": product["id"],
            "limit": 1,
        })
        report = self.call("GET", "/reports/losses?" + query)
        self.assertEqual((report["total"], report["total_known_loss"]), (2, "0.01"))
        row = report["items"][0]
        self.assertEqual(row["known_loss"], "0.00")
        self.assertEqual((row["product_known_loss"], row["product_unknown_lines"]), ("0.01", 0))
