<?php

use App\Ai\Agents\SupportAssistant;
use App\Models\Customer;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;
use Laravel\Ai\Contracts\ConversationStore;
use Laravel\Ai\Models\Conversation;

Route::post('/chats', function (Request $request, ConversationStore $chats) {
    $customer = Customer::fromToken($request);

    return ['chat_id' => $chats->storeConversation($customer->getMorphClass(), $customer->id, 'Support chat')];
});

Route::post('/chats/{chat}/messages', function (Request $request, Conversation $chat) {
    $customer = Customer::fromToken($request);
    abort_unless((bool) $chat->participant?->is($customer), 404);

    $reply = (new SupportAssistant($customer))
        ->continue($chat->id, as: $customer)
        ->prompt($request->input('message'));

    return ['reply' => $reply->text];
});
