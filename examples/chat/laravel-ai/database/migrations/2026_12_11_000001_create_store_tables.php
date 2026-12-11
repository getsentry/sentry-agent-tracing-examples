<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/** The store's tables, with the sample data that the scenarios use. */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('customers', function (Blueprint $table) {
            $table->id();
            $table->string('name');
            $table->string('token');
            $table->boolean('zero_retention');
            $table->timestamps();
        });
        DB::table('customers')->insert([
            ['name' => 'Acme Retail', 'token' => 'token-retail', 'zero_retention' => false],
            ['name' => 'Acme Health', 'token' => 'token-health', 'zero_retention' => true],
        ]);

        Schema::create('products', function (Blueprint $table) {
            $table->id();
            $table->string('name');
            $table->string('price');
        });
        DB::table('products')->insert([
            ['name' => 'Acme Hoodie', 'price' => '$50.00'],
            ['name' => 'Acme Mug', 'price' => '$18.00'],
        ]);

        Schema::create('orders', function (Blueprint $table) {
            $table->id();
            $table->string('item');
            $table->string('status');
        });
        DB::table('orders')->insert([
            ['id' => 1042, 'item' => 'Acme Mug', 'status' => 'shipped'],
            ['id' => 1029, 'item' => 'Acme Hoodie', 'status' => 'cancelled'],
        ]);
    }
};
