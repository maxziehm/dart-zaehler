# Dart-Zähler

Web-App fürs Handy, die beim Darten über die Kamera mitzählt. Sie findet das Board, erkennt die Darts, sagt die Punkte an und merkt, wann die Darts gezogen sind.

**Öffnen:** https://maxziehm.github.io/dart-zaehler/

Die Kamerabilder bleiben auf dem Handy. Nach dem ersten Öffnen läuft die App auch ohne Internet.

## So geht es

1. Handy fest aufstellen: schräg neben dem Board, 40 bis 80 cm entfernt, etwa auf Höhe der Mitte. Das ganze Board muss im Bild sein, mit etwas Platz für die Flights.
2. „Kamera starten“ antippen. Die App legt ein Gitter über das Board. Prüfe, ob es auf den Drähten liegt und die Zahlen stimmen. Findet sie das Board nicht, kannst du es von Hand markieren.
3. Werfen wie immer. Wer seine Darts zieht, gibt an den Nächsten ab.
4. Steht an einem Dart ein Fragezeichen, ist die App unsicher. Antippen und richtigstellen, das geht mit jedem Dart.

Am besten zählt die App bei viel Licht ohne harte Schatten. Die Lampe sollte über dem Board sein oder auf der Seite, auf der das Handy steht.

## Was drin ist

- 301, 501 und 701, mit oder ohne Double Out, Legs, bis zu vier Spieler
- Vorschläge zum Auschecken, Ansage der Punkte, Statistik
- Eingabe von Hand, wenn die Kamera aus ist
- Bilder eines falsch erkannten Darts sichern (im Fenster zum Korrigieren)

Wie gut es zählt, hängt von Licht und Standort ab. Ganz ohne Korrigieren geht es nicht.

## Für Entwickler

Reines JavaScript ohne Build-Schritt. Zum Ausprobieren den Ordner mit einem beliebigen Webserver ausliefern; die Kamera geht nur über `https` oder `localhost`.

| Datei | Aufgabe |
| --- | --- |
| `app.js`, `index.html`, `style.css` | Oberfläche |
| `game.js` | Spielregeln und Statistik |
| `camera.js` | Kamera, Einrichten, Bild mit Gitter |
| `worker.js` | Bildauswertung neben der Oberfläche |
| `tracker.js` | Ablauf am Board: Wurf, Arm im Bild, Ziehen, verrückte Kamera |
| `detect.js` | ein Dart im Vorher-nachher-Bild |
| `board.js` | Board finden und einmessen |
| `sw.js` | Betrieb ohne Internet |

Tests: `npm test` (Node 22, ohne weitere Pakete). Sie spielen ein nachgestelltes Board durch, mit Schatten, Armen und angestoßener Kamera.

Schrift: [Barlow](https://github.com/jpt/barlow), Lizenz in `fonts/LICENSE.txt`.
