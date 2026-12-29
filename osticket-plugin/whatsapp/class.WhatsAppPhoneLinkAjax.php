<?php
require_once INCLUDE_DIR . 'class.ajax.php';
require_once INCLUDE_DIR . 'class.ticket.php';
require_once __DIR__ . '/class.WhatsAppMapping.php';
require_once __DIR__ . '/class.WhatsAppPhoneLink.php';

/** Dialog "WhatsApp-Nummer zuordnen" im Ticket. CSRF prüft osTicket in staff.inc.php. */
class WhatsAppPhoneLinkAjax extends AjaxController
{
    /**
     * Darf der angemeldete Mitarbeiter die Nummer dieses Tickets zuordnen?
     * Gleiche Rechte wie beim Ändern des Ticket-Eigentümers.
     */
    public static function allowed($ticket)
    {
        global $thisstaff;

        return $thisstaff && $ticket && $ticket->checkStaffPerm($thisstaff, Ticket::PERM_EDIT);
    }

    function show($ticketId)
    {
        list($ticket, $mapping) = $this->load($ticketId);
        return $this->render($ticket, $mapping);
    }

    function save($ticketId)
    {
        global $thisstaff;

        list($ticket, $mapping) = $this->load($ticketId);
        $phone = $mapping['phone'];

        if (($_POST['decision'] ?? '') === 'reject') {
            if (!WhatsAppPhoneLink::decide($phone, WhatsAppPhoneLink::REJECTED, $thisstaff->getId())) {
                return $this->render($ticket, $mapping, 'Speichern fehlgeschlagen.');
            }
            $this->note($ticket, 'WhatsApp-Nummer nicht zugeordnet',
                'Die WhatsApp-Nummer +' . $phone . ' ist keinem Kundenprofil zugeordnet.');
            Http::response(201, 'OK');
        }

        // Nur Kunden zulassen, in deren Profil die Nummer wirklich steht
        $candidates = WhatsAppPhoneLink::candidates($phone);
        $user = $candidates[(int) ($_POST['user_id'] ?? 0)] ?? null;
        if (!$user) {
            return $this->render($ticket, $mapping, 'Bitte einen Kunden auswählen.');
        }
        if (!WhatsAppPhoneLink::decide($phone, $user->getId(), $thisstaff->getId())) {
            return $this->render($ticket, $mapping, 'Speichern fehlgeschlagen.');
        }

        // Dieses Ticket vom automatisch angelegten WhatsApp-Benutzer auf den Kunden umhängen
        $owner = $ticket->getOwner();
        if ($owner && WhatsAppUtils::isGeneratedEmail($owner->getEmail()) && $ticket->changeOwner($user)) {
            WhatsAppMapping::setUser($mapping['id'], $user->getId());
        }
        $this->note($ticket, 'WhatsApp-Nummer freigegeben',
            'Die WhatsApp-Nummer +' . $phone . ' ist jetzt dem Kundenprofil Nr. ' . $user->getId() . ' zugeordnet.');
        Http::response(201, 'OK');
    }

    private function load($ticketId)
    {
        $ticket = Ticket::lookup((int) $ticketId);
        if (!$ticket) {
            Http::response(404, 'Ticket nicht gefunden');
        }
        if (!self::allowed($ticket)) {
            Http::response(403, 'Keine Berechtigung');
        }
        $mapping = WhatsAppMapping::findByTicketId($ticket->getId());
        if (!$mapping) {
            Http::response(404, 'Kein WhatsApp-Ticket');
        }
        return [$ticket, $mapping];
    }

    private function note($ticket, $title, $text)
    {
        global $thisstaff;
        $ticket->logNote($title, $text, $thisstaff, false);
    }

    private function render($ticket, $mapping, $error = '')
    {
        $phone = $mapping['phone'];
        $candidates = WhatsAppPhoneLink::candidates($phone);
        $approved = WhatsAppPhoneLink::approvedUser($phone);
        $rejected = WhatsAppPhoneLink::isRejected($phone);

        ob_start();
        include __DIR__ . '/templates/phone-link.tmpl.php';
        return ob_get_clean();
    }
}
