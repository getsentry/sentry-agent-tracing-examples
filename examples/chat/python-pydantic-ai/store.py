"""The store's database: products, orders and payments, in SQLite."""

from sqlalchemy import ForeignKey, String, create_engine, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column
from sqlalchemy.pool import StaticPool


class Base(DeclarativeBase):
    pass


class Product(Base):
    __tablename__ = "products"
    handle: Mapped[str] = mapped_column(String, primary_key=True)
    title: Mapped[str]
    description: Mapped[str]
    price_cents: Mapped[int]


class Order(Base):
    __tablename__ = "orders"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    handle: Mapped[str] = mapped_column(ForeignKey("products.handle"))
    status: Mapped[str]


class Payment(Base):
    __tablename__ = "payments"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"))
    refunded: Mapped[bool] = mapped_column(default=False)


engine = create_engine(
    "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
)
Base.metadata.create_all(engine)

with Session(engine) as session:
    session.add_all(
        [
            Product(handle="acme-hoodie", title="Acme Hoodie", description="Heavyweight fleece hoodie", price_cents=5000),
            Product(handle="acme-mug", title="Acme Mug", description="Stoneware mug, 350 ml", price_cents=1500),
            Product(handle="acme-cap", title="Acme Cap", description="Six-panel cotton cap", price_cents=2000),
        ]
    )
    session.flush()
    session.add_all(
        [
            Order(id="1042", handle="acme-mug", status="shipped"),
            # Order 1029 was imported from the store's previous checkout, without its payment.
            Order(id="1029", handle="acme-cap", status="delivered"),
        ]
    )
    session.flush()
    session.add(Payment(id="pay_1042", order_id="1042"))
    session.commit()


def find_products(query: str) -> list[dict]:
    with Session(engine) as session:
        rows = session.scalars(select(Product).where(Product.title.ilike(f"%{query}%")))
        return [
            {"handle": p.handle, "title": p.title, "description": p.description, "price": f"${p.price_cents / 100:.2f}"}
            for p in rows
        ]


def find_order(order_id: str) -> dict | None:
    with Session(engine) as session:
        order = session.get(Order, order_id)
        return order and {"id": order.id, "product": order.handle, "status": order.status}


def refund_payment(order_id: str) -> str | None:
    """Refunds the order's payment and returns its id, or None when the order has no payment."""
    with Session(engine) as session:
        payment = session.scalar(select(Payment).where(Payment.order_id == order_id))
        if payment is None:
            return None
        payment.refunded = True
        session.commit()
        return payment.id
