# TestData JP: Testing instructions for app reviewers

This guide explains how to test every main feature of TestData JP. The app has not been submitted to the Shopify App Store yet, so this is a draft of the review materials.

The app's interface is in Japanese. Button and field names are shown in Japanese, with an English translation. The step numbers match the English subtitles in the screencast.

## About the app

TestData JP creates Japanese test data (customers, products, and orders) in a Shopify development store, and deletes the data that it created. It is for developers, agencies, and testers who work on stores and apps for Japan.

- **Development stores only.** The server checks the store type before it shows, searches, creates, or deletes data. On any other store, the app shows the page "開発ストア専用のアプリです" (This app is only for development stores) and does nothing else.
- **All orders are test orders.** The app creates them with Shopify's test flag. It does not process payments, request notifications, or reserve inventory.
- **Customer names and addresses are fictional.** By default, email addresses use `example.com`. Address lines contain "テスト用・配送不可" (For testing, do not deliver).

## Before you start

- Use a **development store** whose currency is JPY.
- The app has no separate account or password. Install it and open it from the Shopify admin.
- No setup is needed after installation.
- To test Step 3, the store needs at least one customer that was not created by this app. Use a fictional customer.
- To choose a shipping method in Step 5, the store needs a flat shipping rate for Japan. Without one, leave "配送方法" as "指定しない（送料なし）" (Not specified, no shipping charge).
- Shopify Flow, webhooks, and other apps in the store can react to test orders. Check their settings first.

## Steps

### Step 1. Open the app

Open TestData JP from the Shopify admin. The home page has five cards:

| Card | Purpose |
|---|---|
| 顧客生成 | Generate customers |
| テスト顧客の登録 | Register an existing customer for testing |
| 商品生成 | Generate a product |
| 注文生成 | Generate or duplicate orders |
| 生成履歴 | View the history and delete generated data |

### Step 2. Generate customers

1. Open "顧客生成" (Generate customers).
2. Set "生成件数" (Number of customers) to 3. You can choose 1 to 10.
3. Leave "メール生成方法" (Email type) as "example.com（既定）" (default).
4. Click "内容を確認" (Review), and then click "生成を実行" (Generate).

**Expected result:** The page shows the progress, and then "顧客の生成が完了しました" (Customers generated). Three customers with Japanese names are listed as "住所登録済み" (Address added).

### Step 3. Register an existing customer

This step is optional. It lets you use a customer that the app did not create as the customer of a test order.

1. Open "テスト顧客の登録" (Register test customers).
2. Enter the start of a customer's name or email address, and click "顧客を検索" (Search).
3. Click "登録" (Register), read the notice, and click "確認して登録" (Confirm and register).
4. Click "登録を解除" (Unregister).

**Expected result:** The customer appears under "登録済みの既存顧客" (Registered customers), and disappears after you unregister. Unregistering does not change or delete the customer in Shopify.

### Step 4. Generate a product

1. Open "商品生成" (Generate a product).
2. Enter a "商品名" (Product name) and a "価格" (Price).
3. Click "内容を確認" (Review), and then click "生成を実行" (Generate).

**Expected result:** "商品の生成が完了しました" (Product generated) appears. The app also creates an image of the product name and sets it as the product image. The product is active, but it is not published to any sales channel.

### Step 5. Create test orders

1. Open "注文生成" (Generate orders). Keep "新規作成" (Create new) selected.
2. Set "件数" (Number of orders) to 2. You can choose 1 to 5.
3. Click "商品を追加" (Add products), select one or more products, and click "追加する" (Add).
4. Change the quantities if you like.
5. Set "配送先" (Ship to) to "テスト顧客の住所" (Test customer's address). This is required for products that need shipping.
6. Choose a "配送方法" (Shipping method).
7. Click "内容を確認" (Review), and then click "生成を実行" (Generate).

**Expected result:** "注文の生成が完了しました" (Orders generated) appears, with links to two test orders. Order generation can take from several seconds to about a minute. Note one of the order numbers for Step 6.

You can also set the order date, a specific test customer, additional details, and an order note on this page.

### Step 6. Duplicate an order

1. Open "注文生成" (Generate orders) again, and select "既存注文の複製" (Duplicate an existing order).
2. Enter the order number from Step 5, and click "注文を検索" (Search). Only orders from the last 60 days can be found.
3. Set "配送先" (Ship to) to "テスト顧客の住所" (Test customer's address).
4. Click "内容を確認" (Review), and then click "生成を実行" (Generate).

**Expected result:** One new test order has the same products and quantities, at the current product prices. The original order's customer, address, discounts, shipping charge, and payment status are not copied.

### Step 7. View the history

1. Open "生成履歴" (History).
2. Click "確認" (View) on a row.

**Expected result:** The dialog shows the settings and the result of that run, with links to the generated data.

### Step 8. Delete the generated data

1. On "生成履歴" (History), select the runs for the orders and customers that you created.
2. Click "選択した生成データを削除" (Delete selected data).
3. Check the number of items, and click "削除を実行" (Delete).

**Expected result:** The orders are deleted first, and then the customers. The app deletes only data that it created and recorded. A customer who still has orders cannot be deleted, so select the related order runs too.

After a customer is deleted, Shopify can send a `customers/redact` webhook. The app then erases its records of that customer and the related orders, so those runs can disappear from the history. This is expected.

To delete the test product, select its run in the same way.

## Limits

| Item | Limit |
|---|---|
| Customers | 1 to 10 per run |
| Products | 1 per run |
| Orders | 1 to 5 per run |
| Source of a duplicated order | Orders created in the last 60 days |

- Email aliases are optional. If you choose Gmail or Microsoft aliases in Step 2, mail can reach the address that you enter. Use only an address that you own or have permission to use.
- Delete the generated data before you uninstall the app. The generated customers, products, and orders stay in Shopify after uninstallation, and the app cannot delete them once its records are erased.

## About the screencast

- The screencast has no audio. It has English subtitles.
- Waiting time is shortened, and the pointer was added afterwards. The form and result parts of Steps 5 and 6 were recorded separately and joined.
- The row that shows the store's domain is hidden in the confirmation dialogs. In the app, "対象ストア" (Target store) is shown there.
- Installation is not included yet.
