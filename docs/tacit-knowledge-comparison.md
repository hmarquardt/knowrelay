# Tacit Knowledge Comparison — Transcript-Only vs. Multimodal Video

Generated: `2027-01-01T14:41:07.209815+00:00` · Model: `gemini-3.8-flash` (text-only cost: **$0.021402**, `1478` in / `1342` out / `1216` thinking tokens).

## Why Multimodal Extraction Matters

This comparison feeds **only** the extracted Portuguese spoken transcript of `enxertia-p1-full-segmented-v2` into `gemini-3.8-flash` with zero video frames, then pairs the missing details directly against KnowRelay's existing multimodal extraction.

| Package | Actions | Evidence | Visual-only / Non-spoken | Deictic Speech Requiring Video |
| --- | ---: | ---: | ---: | ---: |
| `enxertia-p1-full-segmented-v2` | 23 | 31 | 2 | 24 |
| `pottery-p1-seq` | 5 | 7 | 5 | 0 |
| `origami-p3-part1-full` | 44 | 73 | 4 | 20 |

- **Grafting transcript-only recoverable steps:** 10 (vs. 23 multimodal actions with timestamped evidence).
- **Concrete gaps flagged by transcript-only analysis:** 9 moments where spoken words alone do not specify hand placement, tool orientation, alignment, or visual checks.

## Representative Paired Examples (Grafting)

| Timestamp | Spoken Phrase | Missing From Transcript | Observed in Video |
| --- | --- | --- | --- |
| `00:27–00:34` | Vai vir aqui nos 30 centímetros, né? A enxertia aqui é do tipo garfagem. Você corta o topo aqui do porta-enxerto. | A angulação exata da lâmina em relação ao caule (se corte reto transversal ou inclinado) e a posição das mãos segurando a planta durante a decapitação. | Demonstrator places pruning shears at approximately 30 cm height on the rootstock stem and snips off the top canopy. |
| `00:37–00:46` | Um é esse aqui chamado fenda cheia, em que você abre uma fenda aqui no porta-enxerto, tá? | A profundidade exata da fenda longitudinal no porta-enxerto, o ponto de entrada da lâmina no centro do corte e o movimento manual utilizado para fender o caule sem rachá-lo em excesso. | Large white text overlay 'Fenda cheia' appears as the demonstrator presses the knife blade into the top center of the rootstock to split it. |
| `01:33–01:41` | Você corta aqui... vem aqui, faz tipo uma cunha, né? | O ângulo de corte, o comprimento das faces da cunha, se os cortes são simétricos de ambos os lados e a empunhadura do canivete. | _(no exact timestamp match)_ |
| `01:48–02:04` | Então, ó... você coloca aqui... Ó aí. Sendo do mesmo diâmetro, as cascas estão coincidentes. Aí passa a seiva daqui pra cá. | O ajuste fino de profundidade da inserção da cunha dentro da fenda e a conferência visual do contato exato entre as zonas cambiais. | Demonstrator pushes the wedge into the cleft, checks flush alignment of barks on both edges. |
| `02:04–02:20` | Agora você vem com o fitilho... amarra firme aqui também, tá? Pra não entrar água aqui. Se entrar água apodrece. Deixa uma ponta sobrando aqui do fitilho... | O sentido de enrolamento do fitilho (de baixo para cima ou vice-versa), a sobreposição das voltas, a tensão aplicada e o nó executado deixando a ponta. | Demonstrator tightly winds clear plastic strip around the grafted section and leaves a trailing end. |
| `02:30–02:47` | Então você vem aqui ó, deixa um pouquinho folgado em cima, passa aqui amarrando a boca. | A altura exata da folga no topo do saquinho de dindim em relação à ponta do garfo e a técnica utilizada para amarrar/vedar a boca do saquinho. | Demonstrator slides plastic pouch over scion, ties the open base securely with the leftover tape, and inspects the enclosure. |
| `02:47–03:04` | Fenda vazia é exatamente o contrário: você faz a cunha de baixo para cima. Aí agora você vem aqui ó... É, porque aqui eu tô reaproveitando, né? Tá vendo? | A orientação espacial invertida dos cortes da 'fenda vazia' e como as peças são fisicamente encaixadas. | _(no exact timestamp match)_ |
| `03:08–03:23` | Inglês simples, você pega aqui, ó... Encosta, ó. | A inclinação do corte em bisel da garfagem inglês simples e a forma como as duas superfícies cortadas são sobrepostas e alinhadas. | _(no exact timestamp match)_ |

## Honest Limitations

- Both the transcript baseline and the multimodal extraction are AI-generated (`preliminary_unverified`), not independent horticultural expert ground truth.
- Rapid hand motions, occlusion, or frame sampling can still omit subtle tactile details (e.g., exact blade pressure or clay moisture) even with multimodal video.
- For silent Act I Pottery (`pottery-p1-seq`), **5 of 7** evidence windows have no spoken explanation at all — multimodal video preserves observable gestures while keeping cultural meaning openly marked as unresolved.
