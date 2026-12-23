from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0053_user_consent'),
    ]

    operations = [
        migrations.AddField(
            model_name='user',
            name='profile_picture_cloudinary_id',
            field=models.CharField(blank=True, default='', max_length=255),
        ),
    ]
