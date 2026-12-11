<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Http\Request;

/** A business that uses the store. One with zero_retention must not have its chats kept by anyone else. */
class Customer extends Model
{
    protected $casts = ['zero_retention' => 'boolean'];

    /** The customer whose API token came with the request, also available as $request->user(). */
    public static function fromToken(Request $request): self
    {
        $customer = self::where('token', $request->bearerToken())->firstOrFail();
        $request->setUserResolver(fn () => $customer);

        return $customer;
    }
}
