<?php
/**
 * Freigabe "WhatsApp-Nummer gehört zu Kunde"
 *
 * Eine Rufnummer im Kundenprofil beweist nichts, denn jeder kann dort eine fremde
 * Nummer eintragen. Deshalb gilt die Zuordnung erst, wenn ein Mitarbeiter sie
 * einmalig bestätigt hat. Je WhatsApp-Nummer gibt es höchstens eine Entscheidung.
 *
 * WhatsApp liefert Nummern immer mit Ländervorwahl. Sie werden nie umgedeutet,
 * nur die frei geschriebene Nummer im Profil wird in diese Form gebracht.
 *
 * @package WhatsAppPlugin
 */

require_once __DIR__ . '/class.WhatsAppUtils.php';

class WhatsAppPhoneLink
{
    /** user_id einer abgelehnten Nummer */
    const REJECTED = 0;

    /**
     * Legt die Tabelle an, falls sie fehlt
     */
    public static function createTable()
    {
        db_query('CREATE TABLE IF NOT EXISTS `' . self::table() . '` (
            `phone` VARCHAR(20) NOT NULL PRIMARY KEY,
            `user_id` INT UNSIGNED NOT NULL DEFAULT 0,
            `staff_id` INT UNSIGNED NOT NULL,
            `created` DATETIME NOT NULL,
            INDEX `idx_user` (`user_id`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
    }

    /**
     * Freigegebener Kunde zu einer WhatsApp-Nummer
     *
     * Steht im Profil inzwischen eine andere Nummer, gilt die Freigabe nicht mehr.
     *
     * @param string $phone WhatsApp-Nummer
     * @return User|null
     */
    public static function approvedUser($phone)
    {
        $userId = self::decision($phone);
        if (!$userId) {
            return null;
        }
        $row = db_fetch_array(db_query(
            'SELECT phone FROM `' . TABLE_PREFIX . 'user__cdata` WHERE user_id = ' . $userId
        ));
        return $row && WhatsAppUtils::profilePhoneMatches($row['phone'], $phone) ? User::lookup($userId) : null;
    }

    /**
     * @param string $phone WhatsApp-Nummer
     * @return bool True, wenn ein Mitarbeiter die Zuordnung abgelehnt hat
     */
    public static function isRejected($phone)
    {
        return self::decision($phone) === self::REJECTED;
    }

    /**
     * Kunden, in deren Profil diese Nummer steht (ohne die automatisch angelegten WhatsApp-Benutzer)
     *
     * @param string $phone WhatsApp-Nummer
     * @return User[]
     */
    public static function candidates($phone)
    {
        $prefix = TABLE_PREFIX;
        $res = db_query("SELECT u.id, c.phone
            FROM `{$prefix}user` u
            JOIN `{$prefix}user__cdata` c ON c.user_id = u.id
            WHERE " . WhatsAppUtils::phoneMatchSql('c.phone', $phone) . '
            ORDER BY u.id LIMIT 50');

        $users = [];
        while ($row = db_fetch_array($res)) {
            $user = User::lookup($row['id']);
            if ($user && !WhatsAppUtils::isGeneratedEmail($user->getEmail())
                && WhatsAppUtils::profilePhoneMatches($row['phone'], $phone)) {
                $users[$user->getId()] = $user;
            }
        }
        return $users;
    }

    /**
     * Speichert die Entscheidung eines Mitarbeiters
     *
     * @param string $phone WhatsApp-Nummer
     * @param int $userId Kunde oder self::REJECTED
     * @param int $staffId Mitarbeiter
     * @return bool
     */
    public static function decide($phone, $userId, $staffId)
    {
        return (bool) db_query(sprintf(
            'REPLACE INTO `%s` (`phone`, `user_id`, `staff_id`, `created`) VALUES (%s, %d, %d, NOW())',
            self::table(), db_input(self::digits($phone)), $userId, $staffId
        ));
    }

    /**
     * Entfernt die Freigaben eines gelöschten Kunden
     *
     * @param int $userId
     */
    public static function deleteByUserId($userId)
    {
        if ((int) $userId > 0) {
            db_query('DELETE FROM `' . self::table() . '` WHERE `user_id` = ' . (int) $userId);
        }
    }

    /** @return int|null null = noch nicht entschieden */
    private static function decision($phone)
    {
        $row = db_fetch_array(db_query(
            'SELECT `user_id` FROM `' . self::table() . '` WHERE `phone` = ' . db_input(self::digits($phone))
        ));
        return $row ? (int) $row['user_id'] : null;
    }

    private static function digits($phone)
    {
        return preg_replace('/\D/', '', (string) $phone);
    }

    private static function table()
    {
        return TABLE_PREFIX . 'whatsapp_phone_link';
    }
}
