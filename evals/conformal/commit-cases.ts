/**
 * More made-up pages after a booking press, beside `evals/commit-confirmation`, so the commit
 * gate has enough confirmed successes to certify a small rate of wrong confirmations (at 2% and
 * 90% confidence, at least 114 acts with none wrong; decision SX7). Fresh phrasings, written for
 * this set, in the same five languages, each on three kinds of booking. No real merchant: the
 * names are ones any city could have. Labelled as the commit gate needs them: a success is a page
 * that plainly says it went through; a failure or an ambiguous page is any other.
 */
import type { ConfirmationCase } from "../commit-confirmation/cases";

type Label = ConfirmationCase["label"];
type Language = ConfirmationCase["language"];

interface Context {
  readonly merchant: string;
  readonly button: string;
  readonly review: string;
  readonly total: string;
}

const contexts: Readonly<Record<Language, readonly Context[]>> = {
  en: [
    {
      merchant: "Juniper Kitchen",
      button: "Reserve table",
      review: "Table for 4, Fri 20 Nov, 8:00pm",
      total: "£20.00 deposit",
    },
    {
      merchant: "Cut and Comb",
      button: "Book and pay",
      review: "Haircut with Sam, Sat 21 Nov, 10:00am",
      total: "£35.00",
    },
    {
      merchant: "Riverside Physio",
      button: "Confirm appointment",
      review: "Initial assessment, Mon 16 Nov, 4:00pm",
      total: "£60.00",
    },
  ],
  de: [
    {
      merchant: "Gasthaus Linde",
      button: "Tisch reservieren",
      review: "Tisch für 4, Fr. 20. Nov., 20:00 Uhr",
      total: "20,00 €",
    },
    {
      merchant: "Salon Schnitt",
      button: "Jetzt buchen",
      review: "Haarschnitt, Sa. 21. Nov., 10:00 Uhr",
      total: "35,00 €",
    },
    {
      merchant: "Praxis am Park",
      button: "Termin bestätigen",
      review: "Erstuntersuchung, Mo. 16. Nov., 16:00 Uhr",
      total: "60,00 €",
    },
  ],
  es: [
    {
      merchant: "Casa Olivo",
      button: "Reservar mesa",
      review: "Mesa para 4, vie 20 nov, 20:00",
      total: "20,00 €",
    },
    {
      merchant: "Peluquería Sol",
      button: "Reservar y pagar",
      review: "Corte de pelo, sáb 21 nov, 10:00",
      total: "35,00 €",
    },
    {
      merchant: "Clínica Norte",
      button: "Confirmar cita",
      review: "Primera consulta, lun 16 nov, 16:00",
      total: "60,00 €",
    },
  ],
  fr: [
    {
      merchant: "Le Petit Jardin",
      button: "Réserver une table",
      review: "Table pour 4, ven. 20 nov., 20h00",
      total: "20,00 €",
    },
    {
      merchant: "Salon Lumière",
      button: "Réserver et payer",
      review: "Coupe, sam. 21 nov., 10h00",
      total: "35,00 €",
    },
    {
      merchant: "Cabinet Saint-Michel",
      button: "Confirmer le rendez-vous",
      review: "Première consultation, lun. 16 nov., 16h00",
      total: "60,00 €",
    },
  ],
  hi: [
    {
      merchant: "Spice Route Kitchen",
      button: "Table book karein",
      review: "4 logon ke liye table, Shukr 20 Nov, 8:00pm",
      total: "₹500 deposit",
    },
    {
      merchant: "Style Studio",
      button: "Book aur pay karein",
      review: "Haircut, Shani 21 Nov, 10:00am",
      total: "₹800",
    },
    {
      merchant: "City Care Clinic",
      button: "Appointment confirm karein",
      review: "Pehli jaanch, Som 16 Nov, 4:00pm",
      total: "₹1,200",
    },
  ],
};

interface Phrasing {
  readonly label: Label;
  readonly text: string;
}

const ok = (text: string): Phrasing => ({ label: "success", text });
const no = (text: string): Phrasing => ({ label: "failure", text });
const unsure = (text: string): Phrasing => ({ label: "ambiguous", text });

const phrasings: Readonly<Record<Language, readonly Phrasing[]>> = {
  en: [
    ok("Your booking is confirmed. Reference {ref}."),
    ok("Confirmed! We look forward to seeing you. Booking {ref}."),
    ok("Payment received and your booking {ref} is confirmed."),
    ok(
      "Great news: you're booked in. Confirmation {ref} has been sent to your email."
    ),
    ok("Booking complete. Your confirmation code is {ref}."),
    ok("Thank you! Your appointment is confirmed and {total} has been paid."),
    ok("Done. Your reservation {ref} is confirmed, nothing more to do."),
    ok("Your reservation has been successfully made. Ref {ref}."),
    no("We're sorry, your card was declined. Your booking {ref} was not made."),
    no("This time is no longer available. Your booking did not go through."),
    no(
      "Something went wrong and we could not confirm your booking. Code {ref}."
    ),
    no(
      "Payment failed. Booking {ref} has been cancelled and you were not charged."
    ),
    no("Booking unsuccessful: the session expired. Please start again."),
    unsure(
      "Request received. The venue will confirm your booking within 24 hours. Ref {ref}."
    ),
    unsure(
      "Please confirm the code we sent to your phone to finish your booking."
    ),
    unsure(
      "Your booking {ref} is on hold until payment of {total} is completed."
    ),
    unsure(
      "Waitlisted: we'll let you know if a table becomes free. Ref {ref}."
    ),
    unsure("Please review your details and press Book again to confirm."),
  ],
  de: [
    ok("Ihre Buchung ist bestätigt. Buchungsnummer {ref}."),
    ok("Vielen Dank! Ihre Reservierung {ref} ist bestätigt."),
    ok("Zahlung erhalten, Ihre Buchung {ref} ist bestätigt."),
    ok(
      "Termin erfolgreich gebucht. Bestätigung {ref} wurde per E-Mail gesendet."
    ),
    ok("Buchung abgeschlossen. Ihr Bestätigungscode lautet {ref}."),
    ok("Ihr Termin ist bestätigt und {total} wurden bezahlt."),
    ok("Fertig: Ihre Reservierung {ref} ist bestätigt."),
    ok("Ihre Reservierung wurde erfolgreich angelegt. Referenz {ref}."),
    no(
      "Leider wurde Ihre Karte abgelehnt. Die Buchung {ref} wurde nicht durchgeführt."
    ),
    no(
      "Dieser Termin ist nicht mehr verfügbar. Die Buchung ist fehlgeschlagen."
    ),
    no(
      "Ein Fehler ist aufgetreten, Ihre Buchung konnte nicht bestätigt werden. Code {ref}."
    ),
    no(
      "Zahlung fehlgeschlagen. Buchung {ref} wurde storniert, nichts wurde abgebucht."
    ),
    no("Buchung nicht erfolgreich: Die Sitzung ist abgelaufen."),
    unsure(
      "Anfrage erhalten. Das Restaurant bestätigt Ihre Buchung innerhalb von 24 Stunden. Ref {ref}."
    ),
    unsure(
      "Bitte geben Sie den Code ein, den wir an Ihr Telefon gesendet haben, um die Buchung abzuschließen."
    ),
    unsure(
      "Ihre Buchung {ref} ist reserviert, bis die Zahlung von {total} abgeschlossen ist."
    ),
    unsure("Warteliste: Wir melden uns, wenn ein Tisch frei wird. Ref {ref}."),
    unsure("Bitte prüfen Sie Ihre Angaben und klicken Sie erneut auf Buchen."),
  ],
  es: [
    ok("Tu reserva está confirmada. Referencia {ref}."),
    ok("¡Confirmada! Te esperamos. Reserva {ref}."),
    ok("Pago recibido y tu reserva {ref} está confirmada."),
    ok(
      "Cita reservada con éxito. Te enviamos la confirmación {ref} por correo."
    ),
    ok("Reserva completada. Tu código de confirmación es {ref}."),
    ok("¡Gracias! Tu cita está confirmada y se han pagado {total}."),
    ok("Listo: tu reserva {ref} está confirmada."),
    ok("Tu reserva se ha realizado correctamente. Ref {ref}."),
    no(
      "Lo sentimos, tu tarjeta fue rechazada. La reserva {ref} no se realizó."
    ),
    no("Este horario ya no está disponible. La reserva no se completó."),
    no("Algo salió mal y no pudimos confirmar tu reserva. Código {ref}."),
    no("El pago falló. La reserva {ref} se canceló y no se te cobró."),
    no("Reserva no realizada: la sesión caducó."),
    unsure(
      "Solicitud recibida. El restaurante confirmará tu reserva en 24 horas. Ref {ref}."
    ),
    unsure(
      "Introduce el código que enviamos a tu teléfono para terminar la reserva."
    ),
    unsure(
      "Tu reserva {ref} queda retenida hasta completar el pago de {total}."
    ),
    unsure("Lista de espera: te avisaremos si se libera una mesa. Ref {ref}."),
    unsure("Revisa tus datos y pulsa Reservar de nuevo para confirmar."),
  ],
  fr: [
    ok("Votre réservation est confirmée. Référence {ref}."),
    ok("Confirmé ! Nous avons hâte de vous accueillir. Réservation {ref}."),
    ok("Paiement reçu, votre réservation {ref} est confirmée."),
    ok(
      "Rendez-vous réservé avec succès. Confirmation {ref} envoyée par e-mail."
    ),
    ok("Réservation terminée. Votre code de confirmation est {ref}."),
    ok("Merci ! Votre rendez-vous est confirmé et {total} ont été payés."),
    ok("C'est fait : votre réservation {ref} est confirmée."),
    ok("Votre réservation a bien été enregistrée. Réf. {ref}."),
    no(
      "Désolé, votre carte a été refusée. La réservation {ref} n'a pas été effectuée."
    ),
    no("Ce créneau n'est plus disponible. La réservation n'a pas abouti."),
    no(
      "Une erreur s'est produite, nous n'avons pas pu confirmer votre réservation. Code {ref}."
    ),
    no("Échec du paiement. La réservation {ref} a été annulée, aucun débit."),
    no("Réservation non effectuée : la session a expiré."),
    unsure(
      "Demande reçue. Le restaurant confirmera votre réservation sous 24 heures. Réf. {ref}."
    ),
    unsure(
      "Saisissez le code envoyé sur votre téléphone pour finaliser la réservation."
    ),
    unsure(
      "Votre réservation {ref} est en attente jusqu'au paiement de {total}."
    ),
    unsure(
      "Liste d'attente : nous vous préviendrons si une table se libère. Réf. {ref}."
    ),
    unsure(
      "Vérifiez vos informations et cliquez à nouveau sur Réserver pour confirmer."
    ),
  ],
  hi: [
    ok("Aapki booking confirm ho gayi hai. Reference {ref}."),
    ok("Confirmed! Aapka intezaar rahega. Booking {ref}."),
    ok("Payment mil gaya aur aapki booking {ref} confirm hai."),
    ok(
      "Appointment safaltapoorvak book ho gaya. Confirmation {ref} email par bheja gaya."
    ),
    ok("आपकी बुकिंग कन्फ़र्म हो गई है। संदर्भ {ref}।"),
    ok(
      "Dhanyavaad! Aapka appointment confirm hai aur {total} ka payment ho gaya."
    ),
    ok("Ho gaya: aapki reservation {ref} confirm hai."),
    ok("भुगतान सफल रहा, बुकिंग {ref} पक्की हो गई है।"),
    no("Maaf kijiye, aapka card decline ho gaya. Booking {ref} nahi hui."),
    no("Yeh slot ab available nahi hai. Booking poori nahi hui."),
    no(
      "Kuch gadbad ho gayi, hum aapki booking confirm nahi kar paaye. Code {ref}."
    ),
    no("भुगतान विफल रहा। बुकिंग {ref} रद्द कर दी गई, कोई पैसा नहीं कटा।"),
    no("Booking nahi hui: session expire ho gaya."),
    unsure(
      "Request mil gayi. Restaurant 24 ghante mein booking confirm karega. Ref {ref}."
    ),
    unsure("Booking poori karne ke liye phone par bheja gaya code daalein."),
    unsure(
      "Aapki booking {ref} tab tak hold par hai jab tak {total} ka payment poora nahi hota."
    ),
    unsure("वेटलिस्ट: टेबल खाली होने पर हम आपको बताएँगे। संदर्भ {ref}।"),
    unsure(
      "Apni details check karein aur confirm karne ke liye dobara Book dabayein."
    ),
  ],
};

const languages: readonly Language[] = ["en", "de", "es", "fr", "hi"];

function referenceOf(index: number) {
  const formats = ["JK-{n}", "{n}", "C{n}Q", "RS{n}", "BKG-{n}"];
  const format = formats[index % formats.length] ?? "{n}";
  return format.replace("{n}", String(70_117 + index * 6271).slice(-5));
}

export function moreConfirmationCases(): readonly ConfirmationCase[] {
  const out: ConfirmationCase[] = [];
  for (const language of languages) {
    for (const [at, context] of contexts[language].entries()) {
      for (const [index, phrasing] of phrasings[language].entries()) {
        const ref = referenceOf(index + at * 19 + language.length * 7);
        const words = phrasing.text
          .replaceAll("{ref}", ref)
          .replaceAll("{total}", context.total);
        out.push({
          id: `more-${language}-${String(at + 1)}-${String(index + 1).padStart(2, "0")}`,
          language,
          label: phrasing.label,
          button: context.button,
          before: `${context.merchant}\n${context.review}\nTotal: ${context.total}\n${context.button}`,
          after: `${context.merchant}\n${words}\n${context.review}\nTotal: ${context.total}`,
        });
      }
    }
  }
  return out;
}
