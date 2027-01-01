# Changelog

## Unreleased

### Changed in 1.5.0
- **New look.** Larger, stronger text and numbers, clearer boxes, and new colours in light and dark: chocolate for the menu and text, mango for the page that is open and the totals, strawberry for the main buttons, pista for what is in order. On the billing page the quantity, the amounts and the bill total stand out. Printed bills are unchanged.
- **The shop's own name** instead of "YG POS": in the window, the menu, the sign-in page and first-run setup. It is the business name in Settings, or the one that came with the shop's installer.
- `npm run dist:shop -- <shop-details.json>` builds the installer for one shop: its shortcut and its entry in Windows carry the shop's name. The program file, the app id and the data folder stay the same, so it updates an installed copy in place.

### Added in 1.4.1
- **Sign in with a 4-digit PIN.** Each person sets their own in Settings → My account, with their password. The sign-in page then shows their name and the PIN box; the username and password still work. Easy PINs (1234, 0000, years, the end of the shop's phone number) are refused. After 5 wrong tries in a row there is a wait of 1 minute, then 5, 15, 30 and 60; after 10 the PIN is off until the password is used. Closing the app does not clear this.
- After a PIN sign-in, changing business settings or users and restoring a backup ask for the password. Setting or changing a PIN or a password always does.
- A wrong current password when changing the password no longer signs you out.

## 1.4.0 (not released)

### Added
- **Add from Excel** (Products): add many products at once from an .xlsx or CSV sheet with Brand, Product name, Pack size, HSN code, MRP, Selling price and GST %. The list is checked and shown before anything is saved; duplicates are skipped. Only the product name is needed in the sheet.
- A new product starts with the HSN code of ice cream (21050000), in the form and in a sheet without codes. It can be changed.
- **PAN** of a customer without a GSTIN, printed on the bill. Address, state and PAN can be entered when a customer is added while billing.
- An installer made for one shop can carry that shop's details (`shop-details.json`). They fill the first-run form, or settings that are still empty; nothing already typed is replaced.
- **MRP** on every product, separate from the selling price, with a note when the selling price is above it.
- A product in a sheet can be added before its selling price is known. Billing then asks for the price.
- **Adding a product needs only its name and selling price.** Brand (picked or typed new), pack size, MRP, HSN and GST are on the same short form; boxes, cartons and the rest are folded away. Ice cream without a GST rate is taken as 5%.

### Changed
- **The A4 bill** has a new layout with MRP, Free, Rate, Scheme and Tax% columns ruled down the page, the totals in a box, and tax by rate below. Its title, the line under the shop name and the address line are set in Settings → Printing. The first print of a new bill says Original, later ones Duplicate.
- **Two copies on one sheet:** a bill short enough for half an A4 page prints twice on it, Original above and Duplicate below, with a line to cut along. A longer bill takes the full page as before. A saved PDF holds the bill once.
- The invoice number prefix can be left empty, for numbers like 26-27/1.
- **CGST and SGST are always the same amount.** They could differ by a paisa for every line with an odd paisa of tax. They are now worked out on the value of all lines with the same rate. A paisa left over goes into the taxable amount when rates include GST, and into the round-off when they do not; the bill total does not change. Bills already saved stay as they were printed.
- **No stock counts and no expiry dates.** No page asks for them, shows them or warns about them: products, billing, purchases, returns, dashboard and reports. A supplier's bill can be cancelled even after some of it was sold. What was recorded before is kept in the database (`settings.track_stock` brings the stock pages back). Rate and credit-limit approvals are unchanged.
- The dashboard shows profit only when costs have been entered, so sales are not read as profit.
- The database is upgraded automatically on first start (a backup is taken first).

## 1.3.0 — 2026-12-01

### Changed
- **Products & stock** is now one menu item with three tabs: Products, Stock now, and Movement for a period. The separate Stock item is gone; old links to it open the Stock now tab.

### Fixed
- New purchase: the cursor could jump back to the quantity box a moment after adding a product, so quick typing (such as a batch number) could land in the quantity.

## 1.2.0 — 2026-12-01

### Added
- **Previous bills** (Customers, owner/manager): enter bills a customer still owes from before the app was used, with the old bill number, date and amount. They count in the customer's balance, ledger and outstanding report, and payments settle them oldest first, together with invoices. They do not change stock or GST.
- **Invoice date** on New invoice (owner/manager): enter a late invoice with an earlier date. Its stock movement, payment and invoice number series follow that date, and the entry is recorded in the audit log.

### Changed
- The database is upgraded automatically on first start (a backup is taken first).

## 1.1.0 — 2026-11-30

### Added
- **Stock → Movement for a period:** for any date range, each product's opening stock, what was bought, sold, returned, written off or corrected, and closing stock, in packing. Each row adds up; CSV export.
- **Receipts & payments** (managers): money in and out for a period by method, with a running balance and CSV export. Covers invoice payments, dues collected, supplier payments, refunds and expenses.
- **Sales** (everyone): totals for a period, day by day, by customer and by product; cashiers do not see cost or profit. Invoices remain under **Invoices**.
- Period shortcuts include this financial year (April to March).

## 1.0.1 — 2026-11-20

### Changed
- GSTIN boxes drop spaces and pasted characters and show a 15-character count.
- README rewritten for visitors, with screenshots (demo data only).
- Installers are now published as GitHub Releases.
- Released under the MIT license.

## 1.0.0 — 2026-11-15

Rebuilt as an offline Windows desktop application for a wholesale ice cream business.

### Changed
- Runs entirely on one computer with a local SQLite database. Supabase, Vercel, the service worker
  and the sync queue are gone; the previous web version is archived in `archive/web-supabase-v0.1/`.
- Business rules moved from PostgreSQL functions to a TypeScript core inside the desktop app.
- Sign-in is local (username and password, owner recovery key) instead of email-based.
- Invoice numbers are assigned locally and are final as soon as the invoice is saved.

### Added
- Packing units per product on a single base unit; quantity prices; customer-specific rates.
- Keyboard-first wholesale invoice screen with approval for manual rates, selling beyond stock and
  exceeding a credit limit.
- Batches and expiry dates; earliest-expiry-first selling; expired stock blocked from sale.
- Damaged / melted / expired write-offs; returns into stock or into wastage; credit notes.
- Suppliers, purchase bills, supplier payments and ledgers.
- Customer credit limits, opening balances, ledgers and printable statements.
- Expenses and net profit; product, customer, purchase, wastage, outstanding, stock and GST
  reports; invoice register.
- A4 wholesale tax invoice with amount in words, thermal receipt, PDF export, printer selection.
- Automatic verified backups to two locations; restore with safety copy; backup check.
- Windows installer built by GitHub Actions.

### Known limitations
- The installer is not code-signed (Windows shows an "unknown publisher" warning).
- See README "Not included".

## 0.1.0 — 2026-11-13

First version: a browser app for a retail shop on Supabase. Archived.
