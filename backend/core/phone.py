import re

# Partie nationale belge sans le 0 : GSM (45x à 49x, 9 chiffres) ou fixe (8 chiffres).
_BE_NATIONAL = re.compile(r'4[5-9][0-9]{7}|(?!4[5-9])[1-9][0-9]{7}')
_INTERNATIONAL = re.compile(r'[1-9][0-9]{7,14}')


def normalize_phone(raw: str | None) -> str | None:
    """Forme canonique E.164 (+32470112233), ou None si vide ou invalide.

    Un numéro sans préfixe international est lu comme belge. Un 06… français
    sans +33 est donc refusé (None) plutôt que mal interprété.
    """
    value = re.sub(r'[\s./-]', '', raw or '')
    if value.startswith(('+', '00', '32')):
        value = value.replace('(0)', '', 1)  # +32 (0)470…
    value = value.replace('(', '').replace(')', '')

    if value.startswith('+'):
        digits = value[1:]
    elif value.startswith('00'):
        digits = value[2:]
    elif value.startswith('0'):
        digits = '32' + value[1:]
    elif value.startswith('32'):
        digits = value
    else:
        return None

    if digits.startswith('32'):
        national = digits[2:].removeprefix('0')  # +320470…
        return f'+32{national}' if _BE_NATIONAL.fullmatch(national) else None
    return f'+{digits}' if _INTERNATIONAL.fullmatch(digits) else None
