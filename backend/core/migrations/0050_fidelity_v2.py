from django.conf import settings
from django.db import migrations, models


def backfill_referral_codes_and_lifetime(apps, schema_editor):
    """Seed existing users with a referral_code and lifetime_points.

    lifetime_points = loyalty_points (approximation : les points retirés aux
    annulations passées sont perdus). Donne un tier de départ cohérent avec le
    solde actuel. Idempotent : skip les utilisateurs déjà seeded.
    """
    from core.fidelity import generate_referral_code
    from core.models import User as RealUser

    User = apps.get_model('core', 'User')
    for user in User.objects.all():
        updates = {}
        if not user.referral_code:
            # generate_referral_code vérifie l'unicité via `core.models.User` ;
            # les deux tables sont les mêmes à ce stade de la migration.
            updates['referral_code'] = generate_referral_code(RealUser.objects.get(pk=user.pk))
        if user.lifetime_points == 0 and user.loyalty_points > 0:
            updates['lifetime_points'] = user.loyalty_points
        if updates:
            User.objects.filter(pk=user.pk).update(**updates)


def unset_referral_codes(apps, schema_editor):
    User = apps.get_model('core', 'User')
    User.objects.update(referral_code=None, lifetime_points=0)


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0049_willo_photo_analysis'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name='user',
            name='lifetime_points',
            field=models.IntegerField(default=0),
        ),
        migrations.AddField(
            model_name='user',
            name='redemptions_claimed',
            field=models.PositiveIntegerField(default=0),
        ),
        migrations.AddField(
            model_name='user',
            name='referral_code',
            field=models.CharField(blank=True, max_length=20, null=True, unique=True),
        ),
        migrations.AddField(
            model_name='user',
            name='referred_by',
            field=models.ForeignKey(
                blank=True, null=True,
                on_delete=models.deletion.SET_NULL,
                related_name='referrals',
                to=settings.AUTH_USER_MODEL,
            ),
        ),
        migrations.AddField(
            model_name='user',
            name='referral_bonus_credited_at',
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='reservation',
            name='discount_eur',
            field=models.DecimalField(decimal_places=2, default=0, max_digits=6),
        ),
        migrations.CreateModel(
            name='RewardRedemption',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('status', models.CharField(
                    choices=[('pending', 'En attente'), ('confirmed', 'Appliquée'), ('cancelled', 'Annulée')],
                    default='pending', max_length=20,
                )),
                ('amount_eur', models.DecimalField(decimal_places=2, default=5, max_digits=6)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('confirmed_at', models.DateTimeField(blank=True, null=True)),
                ('reservation_applied_to', models.ForeignKey(
                    blank=True, null=True,
                    on_delete=models.deletion.SET_NULL,
                    related_name='reward_redemptions',
                    to='core.reservation',
                )),
                ('user', models.ForeignKey(
                    on_delete=models.deletion.CASCADE,
                    related_name='reward_redemptions',
                    to=settings.AUTH_USER_MODEL,
                )),
            ],
            options={'ordering': ['-created_at']},
        ),
        migrations.AddConstraint(
            model_name='rewardredemption',
            constraint=models.UniqueConstraint(
                condition=models.Q(status='pending'),
                fields=('user',),
                name='unique_pending_redemption_per_user',
            ),
        ),
        migrations.RunPython(backfill_referral_codes_and_lifetime, unset_referral_codes),
    ]
