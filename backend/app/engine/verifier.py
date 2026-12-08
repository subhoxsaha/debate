"""Real symbolic and arithmetic verification utilities powered by SymPy and safe AST parsing."""

from __future__ import annotations

import ast
import operator
import re
from typing import Any

import sympy as sp
from sympy.parsing.sympy_parser import (
    implicit_multiplication_application,
    parse_expr,
    standard_transformations,
)

_TRANSFORMS = standard_transformations + (implicit_multiplication_application,)
_SAFE_OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.Pow: operator.pow,
    ast.USub: operator.neg,
    ast.UAdd: operator.pos,
}


def safe_eval_arithmetic(expr: str) -> float | None:
    """Safely evaluate basic arithmetic AST nodes without calling eval()."""
    try:
        node = ast.parse(expr.strip(), mode="eval").body
    except SyntaxError:
        return None

    def _eval(n: ast.AST) -> float:
        if isinstance(n, ast.Constant) and isinstance(n.value, (int, float)):
            return float(n.value)
        if isinstance(n, ast.BinOp) and type(n.op) in _SAFE_OPS:
            left = _eval(n.left)
            right = _eval(n.right)
            if isinstance(n.op, ast.Div) and right == 0:
                raise ZeroDivisionError
            return float(_SAFE_OPS[type(n.op)](left, right))
        if isinstance(n, ast.UnaryOp) and type(n.op) in _SAFE_OPS:
            return float(_SAFE_OPS[type(n.op)](_eval(n.operand)))
        raise ValueError("Unsupported AST node")

    try:
        return _eval(node)
    except Exception:
        return None


def parse_sympy_expr(raw: str) -> sp.Expr | None:
    """Parse a clean numeric/algebraic expression into a SymPy expression."""
    cleaned = raw.strip().replace("^", "**").replace(",", "").replace("$", "")
    cleaned = re.sub(r"\\frac\{([^}]+)\}\{([^}]+)\}", r"(\1)/(\2)", cleaned)
    cleaned = cleaned.replace("\\", "")
    if not cleaned or len(cleaned) > 120:
        return None
    try:
        return parse_expr(cleaned, transformations=_TRANSFORMS, evaluate=True)
    except Exception:
        return None


def are_answers_equivalent(a: str | None, b: str | None) -> bool:
    """Check exact, numeric, or SymPy symbolic equivalence between two candidate answers."""
    if not a or not b:
        return False
    sa, sb = a.strip(), b.strip()
    if sa.lower() == sb.lower():
        return True

    # Multiple choice normalization
    mc_a = re.fullmatch(r"(?:option\s*)?([a-d])\)?\.?", sa.lower())
    mc_b = re.fullmatch(r"(?:option\s*)?([a-d])\)?\.?", sb.lower())
    if mc_a and mc_b:
        return mc_a.group(1) == mc_b.group(1)

    ea = parse_sympy_expr(sa)
    eb = parse_sympy_expr(sb)
    if ea is not None and eb is not None:
        try:
            diff = sp.simplify(ea - eb)
            if diff == 0:
                return True
            if ea.is_number and eb.is_number:
                return abs(complex(ea.evalf()) - complex(eb.evalf())) < 1e-6
        except Exception:
            pass
    return False


def verify_question_math(question: str) -> list[str]:
    """Run real SymPy/AST verification checks for equations or arithmetic present in a prompt."""
    checks: list[str] = []

    # 1. Solve single-variable linear/polynomial equations like "3x - 7 = 2x + 11"
    # Match math tokens around '=' without capturing preceding English prose words
    _TERM = r"(?:\d+[a-zA-Z]?|\b[a-zA-Z]\b|[+\-*/^().\s])+"
    eq_matches = re.findall(rf"({_TERM}={_TERM})", question)
    for eq_raw in eq_matches[:2]:
        lhs_s, rhs_s = eq_raw.split("=", 1)
        lhs_s = lhs_s.strip(" .")
        rhs_s = rhs_s.strip(" .")
        if not any(ch.isdigit() for ch in eq_raw):
            continue
        lhs = parse_sympy_expr(lhs_s)
        rhs = parse_sympy_expr(rhs_s)
        if lhs is not None and rhs is not None:
            free = list((lhs - rhs).free_symbols)
            if len(free) == 1:
                try:
                    sol = sp.solve(sp.Eq(lhs, rhs), free[0])
                    if sol:
                        formatted = ", ".join(str(s) for s in sol[:3])
                        checks.append(f"SymPy equation solve ({lhs_s} = {rhs_s}): {free[0]} = {formatted}")
                except Exception:
                    pass

    # 2. Evaluate explicit arithmetic expressions like "24 * 5" or "1 + 2"
    arith_matches = re.findall(r"(?<![a-zA-Z])(\d+(?:\.\d+)?(?:\s*[+\-*/^]\s*\d+(?:\.\d+)?)+)", question)
    for expr in arith_matches[:3]:
        val = safe_eval_arithmetic(expr.replace("^", "**"))
        if val is not None:
            fmt = str(int(val)) if float(val).is_integer() else f"{val:.4g}"
            checks.append(f"AST arithmetic check ({expr.strip()}): {fmt}")

    return checks


def extract_answer_from_prose(text: str) -> tuple[str | None, float]:
    """Extract a candidate answer and confidence from unstructured E3 LLM prose."""
    # Look for explicit markers first
    patterns = [
        r"(?:final answer|answer|conclusion|therefore|thus)\s*(?:is|:|=)\s*\*?\*?([^\n.;]+)",
        r"####\s*([^\n]+)",
        r"\\boxed\{([^}]+)\}",
        r"\bOption\s+([A-D])\b",
    ]
    extracted: str | None = None
    for pat in patterns:
        m = re.search(pat, text, flags=re.IGNORECASE)
        if m:
            extracted = m.group(1).strip(" :=*`")
            break

    if extracted is None:
        # Fallback: single trailing number or multiple choice letter
        mc = re.search(r"\b([A-D])\b\s*$", text.strip())
        if mc:
            extracted = mc.group(1)

    conf_match = re.search(r"confidence[:\s]+(0(?:\.\d+)?|1(?:\.0+)?|\d{1,3}%)", text, flags=re.IGNORECASE)
    conf = 0.68
    if conf_match:
        raw_c = conf_match.group(1)
        if raw_c.endswith("%"):
            conf = min(1.0, max(0.0, float(raw_c[:-1]) / 100.0))
        else:
            conf = min(1.0, max(0.0, float(raw_c)))
    return extracted, conf
