"""The signed-in users. A real app reads these from its database."""

from dataclasses import dataclass


@dataclass(frozen=True)
class User:
    id: str
    opted_out: bool = False


TOKENS = {
    "token-ada": User("user-ada-1001"),
    "token-grace": User("user-grace-1002", opted_out=True),
}


def user_for(authorization: str) -> User | None:
    return TOKENS.get(authorization.removeprefix("Bearer "))
