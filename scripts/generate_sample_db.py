#!/usr/bin/env python3
import argparse
import random
import sqlite3
from datetime import datetime, timedelta
from pathlib import Path


SCHEMA = """
PRAGMA foreign_keys = ON;

CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE, -- 登录邮箱，全局唯一
    display_name TEXT NOT NULL, -- 界面展示名称
    full_name TEXT NOT NULL, -- 用户真实姓名（演示数据）
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invited', 'disabled')), -- 账号状态
    country TEXT NOT NULL DEFAULT 'CN', -- 国家或地区代码
    phone TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sku TEXT NOT NULL UNIQUE, -- 商品 SKU，全局唯一
    name TEXT NOT NULL, -- 商品名称
    description TEXT,
    category TEXT NOT NULL,
    price_cents INTEGER NOT NULL CHECK (price_cents >= 0), -- 单价，以分为单位避免浮点误差
    currency TEXT NOT NULL DEFAULT 'CNY',
    stock_quantity INTEGER NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_number TEXT NOT NULL UNIQUE, -- 面向客户的订单编号
    user_id INTEGER NOT NULL, -- 下单用户，关联 users.id
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'shipped', 'completed', 'cancelled')), -- 订单生命周期
    subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
    shipping_cents INTEGER NOT NULL DEFAULT 0 CHECK (shipping_cents >= 0),
    discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
    total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
    currency TEXT NOT NULL DEFAULT 'CNY',
    shipping_address TEXT NOT NULL,
    note TEXT,
    ordered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    paid_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT
);

CREATE TABLE order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL, -- 所属订单，关联 orders.id
    product_id INTEGER NOT NULL, -- 商品，关联 products.id
    quantity INTEGER NOT NULL CHECK (quantity > 0), -- 购买数量
    unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
    discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
    line_total_cents INTEGER NOT NULL CHECK (line_total_cents >= 0),
    product_snapshot TEXT NOT NULL, -- 下单时的商品名称快照
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (order_id) REFERENCES orders(id) ON UPDATE CASCADE ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON UPDATE RESTRICT ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_status_created ON users(status, created_at DESC);
CREATE INDEX idx_users_country ON users(country);
CREATE INDEX idx_products_category_active ON products(category, is_active);
CREATE INDEX idx_products_price ON products(price_cents);
CREATE INDEX idx_orders_user_ordered ON orders(user_id, ordered_at DESC);
CREATE INDEX idx_orders_status_ordered ON orders(status, ordered_at DESC);
CREATE INDEX idx_orders_ordered_at ON orders(ordered_at DESC);
CREATE UNIQUE INDEX idx_order_items_order_product ON order_items(order_id, product_id);
CREATE INDEX idx_order_items_product ON order_items(product_id);
CREATE INDEX idx_order_items_order ON order_items(order_id);

CREATE VIEW active_users AS
SELECT id, email, display_name, country, created_at
FROM users
WHERE status = 'active';

CREATE VIEW order_summary AS
SELECT
    o.id AS order_id,
    o.order_number,
    u.display_name AS customer_name,
    o.status,
    o.total_cents,
    o.currency,
    o.ordered_at,
    (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS item_count
FROM orders o
JOIN users u ON u.id = o.user_id;
"""


FIRST_NAMES = ["晨", "雨桐", "子墨", "佳怡", "浩然", "欣妍", "宇轩", "诗涵", "俊杰", "若曦"]
LAST_NAMES = ["王", "李", "张", "刘", "陈", "杨", "赵", "黄", "周", "吴"]
CATEGORIES = [
    ("机械键盘", "KEYBOARD", 29900),
    ("无线鼠标", "MOUSE", 12900),
    ("显示器", "MONITOR", 129900),
    ("USB-C 扩展坞", "DOCK", 39900),
    ("降噪耳机", "AUDIO", 89900),
    ("笔记本电脑支架", "STAND", 15900),
    ("移动固态硬盘", "STORAGE", 59900),
    ("桌面理线盒", "ORGANIZER", 4900),
]
CITIES = ["上海", "北京", "深圳", "杭州", "成都", "南京", "广州", "武汉"]
STATUSES = ["pending", "paid", "shipped", "completed", "cancelled"]


def timestamp(days_ago: int, hour: int = 10) -> str:
    value = datetime(2026, 12, 11, hour, 0, 0) - timedelta(days=days_ago)
    return value.strftime("%Y-%m-%d %H:%M:%S")


def populate(connection: sqlite3.Connection, users: int, products: int, orders: int, seed: int) -> None:
    rng = random.Random(seed)
    user_rows = []
    for index in range(1, users + 1):
        status = "active" if index % 13 else "invited" if index % 2 else "disabled"
        user_rows.append((
            f"user{index:04d}@example.com",
            f"{LAST_NAMES[index % len(LAST_NAMES)]}{FIRST_NAMES[index % len(FIRST_NAMES)]}",
            f"示例用户 {index:04d}",
            status,
            CITIES[index % len(CITIES)],
            f"138{index:08d}"[:11],
            timestamp(index % 180, index % 12),
            timestamp(index % 30, index % 12),
        ))
    connection.executemany(
        "INSERT INTO users(email, display_name, full_name, status, country, phone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        user_rows,
    )

    product_rows = []
    for index in range(1, products + 1):
        category, prefix, base_price = CATEGORIES[(index - 1) % len(CATEGORIES)]
        product_rows.append((
            f"YB-{prefix}-{index:04d}",
            f"YBox {category} {index:03d}",
            f"用于演示 YBox 结构与数据浏览功能的{category}，包含完整商品信息、库存和价格字段。",
            category,
            base_price + (index % 9) * 1000,
            "CNY",
            12 + (index * 17) % 240,
            0 if index % 17 == 0 else 1,
            timestamp(index % 120, index % 12),
            timestamp(index % 20, index % 12),
        ))
    connection.executemany(
        "INSERT INTO products(sku, name, description, category, price_cents, currency, stock_quantity, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        product_rows,
    )

    order_rows = []
    item_rows = []
    for index in range(1, orders + 1):
        order_id = index
        user_id = (index * 7) % users + 1
        status = STATUSES[(index - 1) % len(STATUSES)]
        ordered_at = timestamp(index % 150, 8 + index % 11)
        shipping = 0 if index % 9 == 0 else 1200
        discount = 1000 if index % 11 == 0 else 0
        item_count = 1 + (index % 4)
        selected_products = rng.sample(range(1, products + 1), item_count)
        line_totals = []
        for product_id in selected_products:
            product = product_rows[product_id - 1]
            quantity = 1 + (index + product_id) % 3
            unit_price = product[4]
            line_discount = 500 if (index + product_id) % 7 == 0 else 0
            line_total = unit_price * quantity - line_discount
            line_totals.append(line_total)
            item_rows.append((
                order_id,
                product_id,
                quantity,
                unit_price,
                line_discount,
                line_total,
                product[1],
                ordered_at,
            ))
        subtotal = sum(line_totals)
        paid_at = timestamp(index % 150, 9 + index % 11) if status in ("paid", "shipped", "completed") else None
        order_rows.append((
            f"YB2026{index:07d}",
            user_id,
            status,
            subtotal,
            shipping,
            discount,
            subtotal + shipping - discount,
            "CNY",
            f"{CITIES[index % len(CITIES)]}市示例区数据路 {index % 200 + 1} 号",
            "请在工作日送达。" if index % 5 == 0 else None,
            ordered_at,
            paid_at,
            ordered_at,
            timestamp(index % 15, 12 + index % 8),
        ))
    connection.executemany(
        "INSERT INTO orders(order_number, user_id, status, subtotal_cents, shipping_cents, discount_cents, total_cents, currency, shipping_address, note, ordered_at, paid_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        order_rows,
    )
    connection.executemany(
        "INSERT INTO order_items(order_id, product_id, quantity, unit_price_cents, discount_cents, line_total_cents, product_snapshot, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        item_rows,
    )


def build_database(path: Path, users: int, products: int, orders: int, seed: int) -> None:
    resolved_output = path.expanduser().resolve()
    script = Path(__file__).resolve()
    project_root = script.parents[1]
    if (
        resolved_output == script
        or resolved_output.suffix.lower() not in {".db", ".sqlite", ".sqlite3"}
    ):
        raise ValueError("Refusing to replace a non-database or project file")
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        path.unlink()
    connection = sqlite3.connect(path)
    try:
        connection.executescript(SCHEMA)
        populate(connection, users, products, orders, seed)
        connection.commit()
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
        violations = connection.execute("PRAGMA foreign_key_check").fetchall()
        if integrity != "ok" or violations:
            raise RuntimeError(f"Sample database verification failed: {integrity}, {violations}")
    finally:
        connection.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate the deterministic YBox SQLite sample database.")
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] / "examples" / "sample.db")
    parser.add_argument("--users", type=int, default=80)
    parser.add_argument("--products", type=int, default=48)
    parser.add_argument("--orders", type=int, default=240)
    parser.add_argument("--seed", type=int, default=20261211)
    args = parser.parse_args()
    if args.users < 1 or args.products < 4 or args.orders < 1:
        parser.error("users/orders must be positive and products must be at least 4")
    build_database(args.output, args.users, args.products, args.orders, args.seed)
    print(f"Created {args.output} ({args.users} users, {args.products} products, {args.orders} orders)")


if __name__ == "__main__":
    main()
