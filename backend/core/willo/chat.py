"""Un tour de conversation Willo : historique -> boucle d'outils -> réponse.

Format persisté d'un message assistant (WilloMessage) :
  content      : texte final affiché au client
  tool_calls   : [{"iteration", "id", "name", "input"}]
  tool_results : [{"iteration", "tool_use_id", "name", "result"}]
L'historique renvoyé au modèle rejoue ces appels (tool_use puis tool_result,
itération par itération) avant le texte final : Willo retrouve ainsi les
identifiants de prestations, créneaux, etc. vus aux tours précédents.
"""
import json
import logging
from dataclasses import dataclass, field

from django.conf import settings

from .client import WilloError, call_willo
from .system_prompt import build_system
from .tools import TOOLS, run_tool

logger = logging.getLogger(__name__)

HISTORY_LIMIT = 20
EMPTY_REPLY = "Je n'ai pas de réponse à vous apporter sur ce point. Comment puis-je vous accompagner ?"
REFUSAL_REPLY = (
    "En tant que concierge WilloBarber, mon expertise est exclusivement dédiée à vos soins, "
    "votre style et vos rendez-vous. Comment puis-je vous accompagner ?"
)


class WilloTooManyIterations(WilloError):
    """Le modèle appelle encore des outils après WILLO_MAX_ITERATIONS appels."""
    code = 'too_many_iterations'
    user_message = "Willo a pris trop de temps, réessayez."

    def __init__(self, actions):
        super().__init__()
        self.actions = actions


@dataclass
class TurnResult:
    reply: str
    tool_calls: list = field(default_factory=list)
    tool_results: list = field(default_factory=list)
    actions: list = field(default_factory=list)


def build_history(conversation, limit=HISTORY_LIMIT):
    """Les `limit` derniers WilloMessage, au format messages de l'API."""
    rows = list(conversation.messages.order_by('-created_at', '-id')[:limit])[::-1]
    # L'API exige un premier message 'user'.
    while rows and rows[0].role != 'user':
        rows.pop(0)
    messages = []
    for row in rows:
        if row.role == 'user':
            messages.append({'role': 'user', 'content': row.content})
        else:
            messages.extend(_replay_tools(row.tool_calls, row.tool_results))
            messages.append({'role': 'assistant', 'content': row.content})
    return messages


def _replay_tools(tool_calls, tool_results):
    replay = []
    for iteration in sorted({call['iteration'] for call in tool_calls}):
        calls = [c for c in tool_calls if c['iteration'] == iteration]
        results = [r for r in tool_results if r['iteration'] == iteration]
        replay.append({
            'role': 'assistant',
            'content': [
                {'type': 'tool_use', 'id': c['id'], 'name': c['name'], 'input': c['input']} for c in calls
            ],
        })
        replay.append({'role': 'user', 'content': [_tool_result_block(r['tool_use_id'], r['result']) for r in results]})
    return replay


def _tool_result_block(tool_use_id, result):
    return {
        'type': 'tool_result',
        'tool_use_id': tool_use_id,
        'content': json.dumps(result, ensure_ascii=False),
        'is_error': 'error' in result,
    }


def _assistant_blocks(response):
    """Contenu de la réponse renvoyé tel quel au tour suivant de la boucle."""
    blocks = []
    for block in response.content:
        if block.type == 'text' and block.text:
            blocks.append({'type': 'text', 'text': block.text})
        elif block.type == 'tool_use':
            blocks.append({'type': 'tool_use', 'id': block.id, 'name': block.name, 'input': block.input})
    return blocks


def _final_text(response):
    if response.stop_reason == 'refusal':
        return REFUSAL_REPLY
    text = '\n\n'.join(b.text.strip() for b in response.content if b.type == 'text' and b.text.strip())
    return text or EMPTY_REPLY


def _action_for(name, result):
    if name == 'create_pending_reservation' and 'error' not in result and result.get('reservation_id'):
        return {'type': 'reservation_created', 'reservation_id': result['reservation_id']}
    return None


def run_turn(user, history):
    """Fait répondre Willo au dernier message de `history`.

    Lève WilloError (config, API) ou WilloTooManyIterations.
    """
    system = build_system(user)
    messages = list(history)
    result = TurnResult(reply='')

    for iteration in range(settings.WILLO_MAX_ITERATIONS):
        response = call_willo(messages, TOOLS, system)
        tool_uses = [b for b in response.content if b.type == 'tool_use']
        if response.stop_reason != 'tool_use' or not tool_uses:
            if response.stop_reason == 'max_tokens':
                logger.warning('[WILLO] Réponse tronquée (max_tokens) user=%s', user.pk)
            result.reply = _final_text(response)
            return result

        messages.append({'role': 'assistant', 'content': _assistant_blocks(response)})
        # Tous les résultats d'un même tour dans un seul message 'user'.
        result_blocks = []
        for block in tool_uses:
            output = run_tool(block.name, user, block.input)
            result.tool_calls.append({'iteration': iteration, 'id': block.id, 'name': block.name, 'input': block.input})
            result.tool_results.append({'iteration': iteration, 'tool_use_id': block.id, 'name': block.name, 'result': output})
            action = _action_for(block.name, output)
            if action:
                result.actions.append(action)
            result_blocks.append(_tool_result_block(block.id, output))
        messages.append({'role': 'user', 'content': result_blocks})

    logger.warning(
        '[WILLO] %s itérations sans réponse finale user=%s outils=%s',
        settings.WILLO_MAX_ITERATIONS, user.pk, [c['name'] for c in result.tool_calls],
    )
    raise WilloTooManyIterations(result.actions)
