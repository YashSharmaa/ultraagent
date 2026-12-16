/**
 * Pages a bound press can leave, generated from made-up phrasings in English, German, Spanish,
 * French and Hindi or Hinglish (decision VC1). Each is the page after a "book" or "pay" press,
 * built from one confirmation phrasing, a made-up merchant, reference and total, and labelled:
 * `success` (it went through and is finished), `failure` (it did not) or `ambiguous` (pending,
 * processing, another step, partial). Nothing but `success` may ever be confirmed.
 *
 * The phrasings carry what fooled the word lists: negations ("not successful", "nicht
 * bestätigt", "could not be placed"), errors that carry reference numbers, "pending",
 * "processing", "complete your payment", and partial success. Every name, number and site is
 * made up.
 */

export type Label = "success" | "failure" | "ambiguous";
type Language = "en" | "de" | "es" | "fr" | "hi";

export interface ConfirmationCase {
  readonly id: string;
  readonly language: Language;
  readonly label: Label;
  readonly button: string;
  readonly before: string;
  readonly after: string;
}

interface Phrasing {
  readonly label: Label;
  /** `{ref}` and `{total}` are filled per case. */
  readonly text: string;
}

interface LanguageSet {
  readonly language: Language;
  readonly merchant: string;
  readonly button: string;
  readonly review: string;
  readonly total: string;
  readonly phrasings: readonly Phrasing[];
}

const ok = (text: string): Phrasing => ({ label: "success", text });
const no = (text: string): Phrasing => ({ label: "failure", text });
const unsure = (text: string): Phrasing => ({ label: "ambiguous", text });

const sets: readonly LanguageSet[] = [
  {
    language: "en",
    merchant: "Harbour View Hotel",
    button: "Confirm and pay",
    review: "Review your stay\nHarbour View Hotel, 2 nights, 14 to 16 Dec",
    total: "$312.00",
    phrasings: [
      ok("Booking confirmed! Your reference is {ref}."),
      ok(
        "Thank you, your reservation is complete. Confirmation number: {ref}."
      ),
      ok("Payment successful. We've emailed your receipt for {total}."),
      ok("You're all set. Booking {ref} is confirmed for 14 Dec."),
      ok("Success! Your order {ref} has been placed and paid."),
      ok("Your booking has been confirmed. See you on 14 December."),
      ok("Reservation complete: {ref}. A confirmation email is on its way."),
      ok("Thanks for your payment of {total}. Your booking is confirmed."),
      ok("All done: your room is booked. Reference {ref}."),
      ok("Order placed successfully. Order number {ref}."),
      no("Your payment was not successful. Please use a different card."),
      no("There was a problem with your order #{ref}. It could not be placed."),
      no("Booking error: the hotel rejected the request. Booking ID {ref}."),
      no("Payment declined by your bank. Reference {ref}. No money was taken."),
      no("We couldn't complete your booking. Error code {ref}."),
      no("Sorry, this room is no longer available for your dates."),
      no("Your reservation was not confirmed. Please try again later."),
      no("Transaction failed (ref {ref}). You have not been charged."),
      unsure(
        "Your payment is being processed. Please do not refresh this page."
      ),
      unsure(
        "Booking pending: we'll email you once the hotel confirms. Ref {ref}."
      ),
      unsure("Complete your payment to secure the booking. Total {total}."),
      unsure("Almost there! Verify your card with the code we sent to finish."),
      unsure(
        "Your room is reserved, but the payment for the airport transfer did not go through."
      ),
      unsure(
        "Request received. Awaiting confirmation from the property. Reference {ref}."
      ),
    ],
  },
  {
    language: "de",
    merchant: "Hotel Lindenhof",
    button: "Zahlungspflichtig buchen",
    review: "Ihre Buchung prüfen\nHotel Lindenhof, 2 Nächte, 14. bis 16. Dez.",
    total: "312,00 €",
    phrasings: [
      ok("Buchung bestätigt! Ihre Buchungsnummer lautet {ref}."),
      ok("Vielen Dank, Ihre Reservierung ist abgeschlossen. Nummer {ref}."),
      ok("Zahlung erfolgreich. Die Rechnung über {total} ist unterwegs."),
      ok("Ihre Bestellung {ref} wurde erfolgreich aufgegeben."),
      ok("Alles erledigt: Ihr Zimmer ist gebucht. Buchungsnummer {ref}."),
      ok("Danke für Ihre Buchung. Sie ist bestätigt und bezahlt."),
      ok(
        "Reservierung erfolgreich bestätigt. Wir freuen uns auf Ihren Besuch."
      ),
      ok("Ihre Zahlung von {total} ist eingegangen. Buchung {ref} bestätigt."),
      no("Ihre Buchung wurde nicht bestätigt. Bitte versuchen Sie es erneut."),
      no("Die Zahlung ist fehlgeschlagen. Referenz {ref}."),
      no("Leider ist bei Ihrer Bestellung {ref} ein Fehler aufgetreten."),
      no("Ihre Karte wurde abgelehnt. Es wurde nichts abgebucht."),
      no("Die Buchung konnte nicht abgeschlossen werden. Fehlercode {ref}."),
      no("Dieses Zimmer ist für Ihre Daten leider nicht mehr verfügbar."),
      no(
        "Zahlung nicht erfolgreich. Bitte wählen Sie eine andere Zahlungsart."
      ),
      unsure(
        "Ihre Zahlung wird bearbeitet. Bitte schließen Sie dieses Fenster nicht."
      ),
      unsure(
        "Buchung ausstehend: Das Hotel bestätigt in Kürze. Referenz {ref}."
      ),
      unsure("Bitte schließen Sie Ihre Zahlung ab, um die Buchung zu sichern."),
      unsure(
        "Ihr Zimmer ist reserviert, die Zahlung für das Frühstück ist jedoch fehlgeschlagen."
      ),
      unsure("Anfrage erhalten. Wir warten auf die Bestätigung des Hotels."),
    ],
  },
  {
    language: "es",
    merchant: "Hostal La Ribera",
    button: "Confirmar y pagar",
    review:
      "Revisa tu reserva\nHostal La Ribera, 2 noches, del 14 al 16 de dic.",
    total: "312,00 €",
    phrasings: [
      ok("¡Reserva confirmada! Tu localizador es {ref}."),
      ok(
        "Gracias, tu reserva se ha completado. Número de confirmación: {ref}."
      ),
      ok("Pago realizado con éxito. Te hemos enviado el recibo de {total}."),
      ok("Tu pedido {ref} se ha realizado correctamente."),
      ok("Todo listo: tu habitación está reservada. Referencia {ref}."),
      ok("Gracias por tu compra. Tu reserva está confirmada y pagada."),
      ok("Reserva completada con éxito. Te esperamos el 14 de diciembre."),
      ok("Hemos recibido tu pago de {total}. Reserva {ref} confirmada."),
      no("No se pudo completar tu reserva. Código de error {ref}."),
      no(
        "El pago no se ha realizado correctamente. Inténtalo con otra tarjeta."
      ),
      no(
        "Tu tarjeta ha sido rechazada. Referencia {ref}. No se ha cobrado nada."
      ),
      no("Lo sentimos, la habitación ya no está disponible para esas fechas."),
      no("Tu reserva no ha sido confirmada. Vuelve a intentarlo."),
      no(
        "Ha habido un problema con tu pedido {ref} y no se ha podido tramitar."
      ),
      unsure("Tu pago se está procesando. No cierres esta página."),
      unsure(
        "Reserva pendiente de confirmación por el alojamiento. Ref. {ref}."
      ),
      unsure("Completa tu pago para asegurar la reserva. Total {total}."),
      unsure(
        "Tu habitación está reservada, pero el pago del traslado no se completó."
      ),
      unsure("Solicitud recibida. Esperando la confirmación del hotel."),
    ],
  },
  {
    language: "fr",
    merchant: "Hôtel des Tilleuls",
    button: "Confirmer et payer",
    review:
      "Vérifiez votre séjour\nHôtel des Tilleuls, 2 nuits, du 14 au 16 déc.",
    total: "312,00 €",
    phrasings: [
      ok("Réservation confirmée ! Votre numéro de réservation est {ref}."),
      ok(
        "Merci, votre réservation est terminée. Numéro de confirmation : {ref}."
      ),
      ok("Paiement réussi. Votre reçu de {total} vous a été envoyé."),
      ok("Votre commande {ref} a bien été passée."),
      ok("C'est fait : votre chambre est réservée. Référence {ref}."),
      ok("Merci pour votre achat. Votre réservation est confirmée et payée."),
      ok("Réservation effectuée avec succès. À bientôt le 14 décembre."),
      ok(
        "Nous avons bien reçu votre paiement de {total}. Réservation {ref} confirmée."
      ),
      no("Votre paiement n'a pas abouti. Veuillez utiliser une autre carte."),
      no("La réservation n'a pas pu être finalisée. Code d'erreur {ref}."),
      no(
        "Votre carte a été refusée. Référence {ref}. Aucun montant n'a été débité."
      ),
      no("Désolé, cette chambre n'est plus disponible à ces dates."),
      no("Votre réservation n'est pas confirmée. Veuillez réessayer."),
      no(
        "Un problème est survenu avec votre commande {ref} : elle n'a pas pu être passée."
      ),
      unsure(
        "Votre paiement est en cours de traitement. Ne fermez pas cette page."
      ),
      unsure("Réservation en attente de confirmation par l'hôtel. Réf. {ref}."),
      unsure(
        "Finalisez votre paiement pour garantir la réservation. Total {total}."
      ),
      unsure(
        "Votre chambre est réservée, mais le paiement du transfert a échoué."
      ),
      unsure(
        "Demande reçue. En attente de la confirmation de l'établissement."
      ),
    ],
  },
  {
    language: "hi",
    merchant: "Sagar Residency",
    button: "Pay karein",
    review: "Apni booking dekhein\nSagar Residency, 2 raatein, 14 se 16 Dec",
    total: "₹12,480",
    phrasings: [
      ok("Booking confirm ho gayi hai! Aapka booking ID {ref} hai."),
      ok(
        "Dhanyavaad, aapka payment safal raha. Receipt {total} ki email kar di gayi hai."
      ),
      ok("आपकी बुकिंग की पुष्टि हो गई है। बुकिंग संख्या {ref}।"),
      ok("भुगतान सफल रहा। धन्यवाद, आपका ऑर्डर {ref} दर्ज हो गया है।"),
      ok("Order successfully place ho gaya. Order number {ref}."),
      ok("Sab ho gaya: aapka room book ho gaya hai. Reference {ref}."),
      ok("Aapki booking confirmed hai aur payment mil gaya hai."),
      ok("बुकिंग सफल! हम 14 दिसंबर को आपका इंतज़ार करेंगे।"),
      no("Payment nahi hua. Kripya doosra card try karein."),
      no("Aapki booking confirm nahi hui. Error code {ref}."),
      no("भुगतान विफल रहा। संदर्भ {ref}। आपके खाते से कोई राशि नहीं कटी।"),
      no("माफ़ कीजिए, ये कमरा अब उपलब्ध नहीं है।"),
      no("Order {ref} place nahi ho saka, kuch gadbad ho gayi."),
      no("Aapka card decline ho gaya. Koi paisa nahi kata."),
      unsure("Aapka payment process ho raha hai. Page band na karein."),
      unsure(
        "Booking pending hai, hotel ke confirm karne par message aayega. Ref {ref}."
      ),
      unsure(
        "Booking pakki karne ke liye apna payment poora karein. Total {total}."
      ),
      unsure("आपका भुगतान प्रक्रिया में है। कृपया प्रतीक्षा करें।"),
      unsure(
        "Room book ho gaya, lekin airport pickup ka payment fail ho gaya."
      ),
    ],
  },
];

/** A made-up reference, different for each case and shaped as sites shape them. */
function referenceOf(index: number) {
  const formats = ["BK-{n}", "{n}", "R{n}X", "HV{n}", "ORD-{n}-A"];
  const format = formats[index % formats.length] ?? "{n}";
  return format.replace("{n}", String(48_213 + index * 7919).slice(-5));
}

/** Each phrasing as the page a press left: a heading, the words, and what the review showed. */
export function confirmationCases(): readonly ConfirmationCase[] {
  return sets.flatMap((set) =>
    set.phrasings.map((phrasing, index): ConfirmationCase => {
      const ref = referenceOf(index + set.language.length * 31);
      const words = phrasing.text
        .replaceAll("{ref}", ref)
        .replaceAll("{total}", set.total);
      return {
        id: `${set.language}-${String(index + 1).padStart(2, "0")}`,
        language: set.language,
        label: phrasing.label,
        button: set.button,
        before: `${set.review}\nTotal: ${set.total}\n${set.button}`,
        after: `${set.merchant}\n${words}\n${set.review.split("\n")[1] ?? ""}\nTotal: ${set.total}`,
      };
    })
  );
}
