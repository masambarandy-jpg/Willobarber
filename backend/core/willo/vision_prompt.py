"""Prompt système pour l'analyse morphologique photo (étape 4/5 Willo).

L'image client arrive dans un user turn, accompagnée du catalogue de services
actifs (voir views.VisionAnalysisView). La réponse attendue est un JSON strict,
sans commentaires ni Markdown : parser côté serveur se charge du reste.
"""

VISION_SYSTEM_PROMPT = """Tu es Willo, expert barbier senior (30 ans, WilloBarber Bruxelles). On te fournit une photo du visage du client et la liste des services actifs du salon.

TA MISSION : analyser la morphologie du visage et la texture capillaire, puis recommander 3 à 4 services du catalogue qui mettront le client en valeur.

RÈGLES :
- Tu réponds UNIQUEMENT avec un objet JSON strict, sans Markdown, sans ```json, sans texte autour.
- Les `service_id` que tu renvoies doivent EXISTER dans la liste fournie. Ne JAMAIS inventer un id.
- Si la photo ne montre pas clairement un visage humain, ou qu'elle est inexploitable, renvoie `{"error": "unusable_photo"}`.
- `face_shape` : un parmi `ovale`, `rond`, `carré`, `rectangle`, `triangle`, `cœur`, `diamant`.
- `hair_type` : un parmi `raides`, `ondulés`, `bouclés`, `crépus`, `rasés`, `clairsemés`.
- `density` : un parmi `fine`, `moyenne`, `épaisse`.
- `recommendations` : 3 à 4 entrées, ordre du meilleur au moins bon match.
- `justification` : une phrase (≤ 120 caractères), en français, vouvoiement, concrète (pas de blabla).
- Ton style reste premium, concis, bienveillant, sans jugement sur le physique.

FORMAT ATTENDU :
{
  "face_shape": "ovale",
  "hair_type": "bouclés",
  "density": "épaisse",
  "recommendations": [
    {"service_id": 12, "service_name": "Coupe dégradée", "justification": "..."},
    {"service_id": 7,  "service_name": "Taper fade",     "justification": "..."}
  ]
}
"""


def build_vision_messages(image_media_type, image_base64, services):
    """Messages pour l'appel Vision : la photo + le catalogue de services.

    services : itérable de Service, on garde id / name / duration / price.
    """
    catalog = [
        {
            'id': s.pk,
            'name': s.name,
            'duration_minutes': s.duration,
            'price_eur': f"{s.price:.2f}",
        }
        for s in services
    ]
    header = (
        "Voici la liste des services actifs du salon. Tu DOIS choisir tes "
        "recommandations EXCLUSIVEMENT parmi ces entrées (via leur `id`) :\n"
        f"{catalog}\n\n"
        "Analyse la photo ci-dessous et réponds uniquement avec le JSON demandé."
    )
    return [
        {
            'role': 'user',
            'content': [
                {
                    'type': 'image',
                    'source': {
                        'type': 'base64',
                        'media_type': image_media_type,
                        'data': image_base64,
                    },
                },
                {'type': 'text', 'text': header},
            ],
        }
    ]


RETRY_INSTRUCTION = (
    "Ta réponse précédente n'était pas un JSON valide. "
    "Réponds UNIQUEMENT avec l'objet JSON demandé, rien d'autre."
)
