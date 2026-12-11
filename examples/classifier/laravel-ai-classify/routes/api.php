<?php

use App\Ai\Agents\BillingAgent;
use App\Ai\Agents\TechnicalAgent;
use App\Ai\Triage;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;
use Sentry\Laravel\Integration; // sentry-manual: conversation-id

const NOT_FOR_US = "Thanks for writing. This inbox is for Acme Store orders, so we can't help with this one.";

Route::post('/emails', function (Request $request) {
    $email = $request->input('body');
    Integration::setConversationId($request->input('ticket_id')); // sentry-manual: conversation-id

    $department = Triage::chooseDepartment($email);
    if ($department === null) {
        return ['department' => null, 'reply' => NOT_FOR_US, 'score' => null];
    }

    $agent = $department === 'billing' ? new BillingAgent : new TechnicalAgent;
    $reply = $agent->prompt($email)->text;

    return ['department' => $department, 'reply' => $reply, 'score' => Triage::judgeReply($email, $reply)];
});
