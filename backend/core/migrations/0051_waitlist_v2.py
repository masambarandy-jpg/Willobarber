from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0050_fidelity_v2'),
    ]

    operations = [
        migrations.AddField(
            model_name='waitlistentry',
            name='offer_sent_at',
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='waitlistentry',
            name='offer_expires_at',
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='waitlistentry',
            name='offer_accepted_at',
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='waitlistentry',
            name='position_snapshot',
            field=models.PositiveIntegerField(blank=True, null=True),
        ),
    ]
