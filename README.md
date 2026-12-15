# Treinzicht België

Live kaart van het Belgische spoor: treinen, vertrekborden, stiptheid, hinder en details van het spoornet.
Zusterproject van Treinzicht (heel Europa).

## Wat zit erin

| Onderdeel | Bron | Hoe vaak |
|---|---|---|
| Treinen op de kaart | Transitous (positie berekend uit dienstregeling + realtime vertraging) | elke minuut, zolang iemand kijkt |
| Vertrek- en aankomstborden per station (spoor, spoorwijziging, vertraging, afschaffing, drukte) | NMBS via iRail (api.irail.be) | per station, 1 minuut bewaard |
| Volledige rit van een trein | NMBS via iRail | bij openen |
| Stiptheid vandaag (nationaal, per uur) | Infrabel Open Data: realtime stiptheid | elke 10 minuten bij Infrabel |
| Stiptheid nu op de kaart (per type, per regio, meeste vertraging) | berekend door Treinzicht uit de treinen op de kaart | live |
| Stiptheid gisteren, per maand, belangrijkste incidenten | Infrabel Open Data | dagelijks / maandelijks |
| Storingen en werken | NMBS (iRail) + Infrabel langetermijnplanning | elke 5 minuten |
| Spoornet: lijnnummers, overwegen, kilometerpalen, ETCS/TVM per spoor, technische punten | Infrabel Open Data (CC0) | dagelijks |
| Achtergrond met sporen | OpenRailwayMap (© OpenStreetMap-bijdragers, CC BY-SA 2.0) | – |

Geen API-sleutels nodig.

## Online zetten op Render

1. Maak op GitHub een **Public** repository (bv. `treinzicht-belgie`) en upload alle bestanden van deze map (ook `LICENSE`).
2. Render → **New** → **Blueprint** → kies de repository → **Deploy Blueprint**.
3. Optioneel: zet bij **Environment** de variabele `CONTACT` op je e-mailadres of GitHub-link (wordt meegestuurd naar Transitous en iRail).

De gratis dienst slaapt na 15 minuten zonder bezoek; de eerste keer laden duurt dan ongeveer een minuut.

## Instellingen (optioneel)

| Variabele | Wat het doet | Standaard |
|---|---|---|
| `CONTACT` | Contact voor Transitous en iRail | GitHub-profiel |
| `TRANSITOUS_EVERY` | Seconden tussen twee updates van de treinposities | 60 |

## Voorwaarden van de bronnen

- **Transitous:** de code moet openbaar zijn (MIT-licentie zit erbij), de link naar transitous.org/sources blijft zichtbaar, niet-commercieel en zuinig gebruik.
- **iRail:** zuinig gebruik; de server wacht minstens 0,4 seconde tussen twee verzoeken en bewaart antwoorden 1 minuut.
- **Infrabel Open Data:** CC0.
- **OpenRailwayMap:** bronvermelding staat rechtsonder op de kaart.

Seinposten staan niet met hun ligging in de open data van Infrabel, daarom ontbreken ze op de kaart.
