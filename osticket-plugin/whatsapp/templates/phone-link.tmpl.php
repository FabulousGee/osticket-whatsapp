<?php
/** Dialog zum Zuordnen einer WhatsApp-Nummer. Variablen siehe WhatsAppPhoneLinkAjax::render() */
$approvedId = $approved ? $approved->getId() : 0;
?>
<h3 class="drag-handle">WhatsApp-Nummer zuordnen</h3>
<b><a class="close" href="#"><i class="icon-remove-circle"></i></a></b>
<hr/>
<?php if ($error) { ?>
<div id="msg_error"><?php echo Format::htmlchars($error); ?></div>
<?php } ?>
<p>
    WhatsApp-Nummer: <strong>+<?php echo Format::htmlchars($phone); ?></strong><br>
    Name bei WhatsApp: <?php echo Format::htmlchars($mapping['contact_name'] ?: '–'); ?><br>
    Status: <strong><?php
        echo $approved ? 'zugeordnet' : ($rejected ? 'nicht zugeordnet (abgelehnt)' : 'noch nicht geprüft');
    ?></strong>
</p>
<form method="post" action="#whatsapp/phone-link/<?php echo $ticket->getId(); ?>">
    <?php csrf_token(); ?>
<?php if ($candidates) { ?>
    <p>In diesen Kundenprofilen steht die Nummer:</p>
    <table class="list" width="100%" cellspacing="1" cellpadding="4">
    <?php foreach ($candidates as $user) { ?>
        <tr>
            <td width="20"><input type="radio" name="user_id" id="wa-user-<?php echo $user->getId(); ?>"
                value="<?php echo $user->getId(); ?>"<?php echo $approvedId === $user->getId() ? ' checked' : ''; ?>></td>
            <td><label for="wa-user-<?php echo $user->getId(); ?>"><?php
                echo Format::htmlchars((string) $user->getName()); ?></label></td>
            <td><?php echo Format::htmlchars((string) $user->getEmail()); ?></td>
        </tr>
    <?php } ?>
    </table>
    <p class="faded">Nur freigeben, wenn sicher ist, dass die Nummer dieser Person gehört, zum Beispiel nach
        einer kurzen Rückfrage. Danach kann sie alle ihre Tickets per WhatsApp lesen und beantworten.</p>
<?php } else { ?>
    <p>Die Nummer steht in keinem Kundenprofil. Bitte zuerst beim passenden Kunden eintragen.</p>
<?php } ?>
    <hr>
    <p class="full-width">
        <span class="buttons pull-left">
            <input type="button" name="cancel" class="close" value="Abbrechen">
        </span>
        <span class="buttons pull-right">
            <button type="submit" name="decision" value="reject" class="button"><?php
                echo $approved ? 'Freigabe aufheben' : 'Nicht zuordnen'; ?></button>
<?php if ($candidates) { ?>
            <button type="submit" name="decision" value="approve" class="button">Freigeben</button>
<?php } ?>
        </span>
    </p>
</form>
<div class="clear"></div>
